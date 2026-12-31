// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { NativeChatAttachmentOwner } from '@/store/native-chat/attachments/native-chat-attachment-owner'
import {
  clipboardEventPasteContent,
  selectClipboardImagePaste
} from './native-chat-clipboard-payload'
import { withPastedLinks } from './native-chat-pasted-links'

function imagePaste(owner: NativeChatAttachmentOwner, files: File[], text = '') {
  const clipboardData = new DataTransfer()
  for (const file of files) {
    clipboardData.items.add(file)
  }
  if (text) {
    clipboardData.setData('text/plain', text)
  }
  const event = new ClipboardEvent('paste', { clipboardData })
  const { images } = clipboardEventPasteContent(event, true)
  return images && selectClipboardImagePaste(owner, images)
}

it('stages all web images in clipboard order when the text only lists their names', () => {
  const files = [
    new File(['first'], 'z.png', { type: 'image/png' }),
    new File(['second'], 'a.jpg', { type: 'image/jpeg' })
  ]
  expect(imagePaste({ kind: 'local' }, files, 'a.jpg\r\nz.png')).toMatchObject({
    kind: 'files',
    files: [{ name: 'z.png' }, { name: 'a.jpg' }]
  })
})

it('keeps both same-name pictures for clipboard saves on a web terminal without staging', () => {
  const files = [
    new File(['first'], 'image.png', { type: 'image/png' }),
    new File(['note'], 'note.md', { type: 'text/markdown' }),
    new File(['second'], 'image.png', { type: 'image/png' })
  ]
  expect(
    imagePaste({ kind: 'remote', clipboardImageEnvironmentId: 'paired' }, files)
  ).toMatchObject({
    kind: 'clipboard',
    images: [
      { name: 'image.png', size: 5 },
      { name: 'image.png', size: 6 }
    ]
  })
})

it('preserves the disabled comment attachment notice before routing a web image batch', () => {
  const files = [
    new File(['first'], 'first.png', { type: 'image/png' }),
    new File(['second'], 'second.png', { type: 'image/png' })
  ]
  expect(imagePaste({ kind: 'not-ready', notice: 'blocked' }, files)).toEqual({
    kind: 'notice',
    notice: 'blocked'
  })
})

it('keeps each link on its own occurrence of a repeated label', () => {
  expect(
    withPastedLinks(
      '请看文档或 文档',
      '请看<a href="https://example.org/a">文档</a>或 <a href="https://example.org/b">文档</a>'
    )
  ).toBe('请看[文档](https://example.org/a)或 [文档](https://example.org/b)')
  expect(
    withPastedLinks(
      'Read docs then docs',
      'Read docs then <a href="https://example.org/new">docs</a>'
    )
  ).toBe('Read docs then [docs](https://example.org/new)')
})

it('keeps nonbreaking spaces in the linked occurrence of a repeated label', () => {
  expect(
    withPastedLinks(
      'Yesterday, 1 000 orders. Today, 1\u202f000 orders.',
      'Yesterday, 1 000 orders. Today, <a href="https://example.org/today">1&#8239;000 orders</a>.'
    )
  ).toBe('Yesterday, 1 000 orders. Today, [1\u202f000 orders](https://example.org/today).')
  expect(
    withPastedLinks(
      '☑ API\u00a0docs',
      '<input type="checkbox"> <a href="https://example.org/api">API&nbsp;docs</a>'
    )
  ).toBe('☑ [API\u00a0docs](https://example.org/api)')
  expect(
    withPastedLinks(
      '☑ API\u00a0docs',
      '<input type="checkbox"> <a href="https://example.org/api">API docs</a>'
    )
  ).toBe('☑ [API\u00a0docs](https://example.org/api)')
  expect(
    withPastedLinks(
      '☑ Yesterday 1\u202f000 orders. Today 1 000 orders.',
      '<input type="checkbox"> Yesterday 1\u202f000 orders. Today <a href="https://example.org/today">1&nbsp;000 orders</a>.'
    )
  ).toBe('☑ Yesterday 1\u202f000 orders. Today [1 000 orders](https://example.org/today).')
})

it('does not skip a link to reach a later label with matching nonbreaking spaces', () => {
  expect(
    withPastedLinks(
      '☑ API docs then guide then API\u00a0docs',
      '<input type="checkbox"> <a href="https://example.org/api">API&nbsp;docs</a> then <a href="https://example.org/guide">guide</a> then API&nbsp;docs'
    )
  ).toBe(
    '☑ [API docs](https://example.org/api) then [guide](https://example.org/guide) then API\u00a0docs'
  )
})

it('keeps every link when many labels differ from a long text in nonbreaking spaces', () => {
  const filler = ' word'.repeat(200)
  const numbers = Array.from({ length: 100 }, (_, i) => i + 100)
  const linkedText = (label: (n: number) => string) =>
    `☑ ${numbers.map((n) => label(n) + filler).join('\n')}`
  const html = `<input type="checkbox"> ${numbers
    .map((n) => `<p><a href="https://example.org/${n}">API&nbsp;${n}</a>${filler}</p>`)
    .join('')}`
  const expected = linkedText((n) => `[API ${n}](https://example.org/${n})`)
  expect(
    withPastedLinks(
      linkedText((n) => `API ${n}`),
      html
    )
  ).toBe(expected)
  // An unrelated no-break space in the text turns the exact lookup on.
  expect(withPastedLinks(`${linkedText((n) => `API ${n}`)}\u00a0`, html)).toBe(`${expected}\u00a0`)
  // Many failed exact lookups must leave room to find the last label with ordinary spaces.
  expect(
    withPastedLinks(
      `${linkedText((n) => `API ${n}`)}\nYesterday 1\u202f000 orders. Today 1 000 orders.`,
      `${html}<p>Yesterday 1\u202f000 orders. Today <a href="https://example.org/today">1&nbsp;000 orders</a>.</p>`
    )
  ).toBe(
    `${expected}\nYesterday 1\u202f000 orders. Today [1 000 orders](https://example.org/today).`
  )
  expect(
    withPastedLinks(
      linkedText((n) => `API\u00a0${n}`),
      html.replaceAll('&nbsp;', ' ')
    )
  ).toBe(linkedText((n) => `[API\u00a0${n}](https://example.org/${n})`))
})

it('accounts for list markers and hidden text when locating repeated labels', () => {
  expect(
    withPastedLinks(
      '1. Read docs\n2. docs',
      '<ol><li>Read docs</li><li><a href="https://example.org/new">docs</a></li></ol>'
    )
  ).toBe('1. Read docs\n2. [docs](https://example.org/new)')
  expect(
    withPastedLinks(
      'Read docs then docs',
      '<span style="display:none">Copy</span>Read docs then <a href="https://example.org/new">docs</a>'
    )
  ).toBe('Read docs then [docs](https://example.org/new)')
})

it('keeps code copied from a linked code block as written', () => {
  expect(
    withPastedLinks(
      'Call Copy:\nfunc Copy(dst Writer, src Reader) error',
      '<p>Call <a href="https://example.org/copy">Copy</a>:</p><pre>func Copy(dst <a href="https://example.org/writer">Writer</a>, src <a href="https://example.org/reader">Reader</a>) error</pre>'
    )
  ).toBe('Call [Copy](https://example.org/copy):\nfunc Copy(dst Writer, src Reader) error')
})

it('uses only visible clipboard links and label text, including on a fallback match', () => {
  expect(
    withPastedLinks(
      'Open report then report',
      'Open <a href="https://example.org/before">report<span hidden> (download)</span></a> then <a href="https://example.org/after">report</a>'
    )
  ).toBe('Open [report](https://example.org/before) then [report](https://example.org/after)')
  expect(
    withPastedLinks(
      '请阅读文档',
      '请阅读<a href="https://example.org/guide">文档<span style="display:none"> (PDF)</span></a>'
    )
  ).toBe('请阅读[文档](https://example.org/guide)')
  expect(
    withPastedLinks(
      '☑ Review',
      '<span hidden><a href="https://example.org/archive">Review</a></span><input type="checkbox"> <a href="https://example.org/current">Review</a>'
    )
  ).toBe('☑ [Review](https://example.org/current)')
  expect(
    withPastedLinks(
      'Open report now',
      'Open <a hidden style="display:inline-block" href="https://example.org/report">report</a> now'
    )
  ).toBe('Open [report](https://example.org/report) now')
})
