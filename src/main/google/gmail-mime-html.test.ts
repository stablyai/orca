import { describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../runtime/rpc/core'
import type { GoogleApi } from './google-api-client'
import type { Message } from './google-gmail-message'
import { buildMimeMessage, type MimeDraft } from './gmail-mime-message'
import {
  appendHtmlFragment,
  escapeHtml,
  forwardedHtml,
  quotedHtml,
  withAskedByHtml
} from './gmail-html-body'
import { GOOGLE_WRITE_METHODS } from '../runtime/rpc/methods/google-write'

const hoisted = vi.hoisted(() => {
  const uploaded: string[] = []
  return {
    askedBy: vi.fn<() => Promise<string | null>>(async () => null),
    uploaded
  }
})

vi.mock('../runtime/rpc/google-caller-api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  googleApiForCaller: async (): Promise<GoogleApi> => ({
    email: 'owner@example.com',
    get: async () => {
      throw new Error('Unexpected get')
    },
    find: async () => null,
    send: async (_service, write, read) => {
      hoisted.uploaded.push(String(write.raw?.body ?? ''))
      const value = read({
        id: 'draft-1',
        message: { id: 'msg-1', threadId: 'thread-1' }
      })
      if (value === null) {
        throw new Error('Unexpected response')
      }
      return value
    },
    bytes: async () => new Uint8Array()
  }),
  googleWriteAskedBy: hoisted.askedBy
}))

const baseDraft: MimeDraft = {
  to: ['recipient@example.com'],
  cc: [],
  bcc: [],
  subject: 'Status update',
  attachments: []
}

function decodeBase64Part(part: string): string {
  const split = part.indexOf('\r\n\r\n')
  const encoded = split === -1 ? '' : part.slice(split + 4).replace(/\r\n/g, '')
  return Buffer.from(encoded, 'base64').toString('utf-8')
}

function splitMultipart(mime: string, boundary: string): string[] {
  const delimiter = `--${boundary}`
  const segments = mime.split(delimiter)
  return segments.slice(1, -1).map((segment) => segment.replace(/^\r\n/, '').replace(/\r\n$/, ''))
}

describe('buildMimeMessage HTML and multipart/alternative support', () => {
  it('builds a single-part text/html message with UTF-8 base64 encoding', () => {
    const html = '<p>Quarterly update — €42 &amp; 🚀</p>\n<p>Second line</p>'
    const raw = buildMimeMessage({ ...baseDraft, html }, 'b1')

    expect(raw).toContain('Content-Type: text/html; charset="UTF-8"\r\n')
    expect(raw).toContain('Content-Transfer-Encoding: base64\r\n')
    expect(raw).not.toContain('text/plain')
    expect(raw).not.toContain('multipart/')
    expect(decodeBase64Part(raw)).toBe(html.replace(/\n/g, '\r\n'))
  })

  it('wraps text/html with attachments in multipart/mixed', () => {
    const html = '<p>See attached report.</p>'
    const raw = buildMimeMessage(
      {
        ...baseDraft,
        html,
        attachments: [{ name: 'report.txt', type: 'text/plain', data: Buffer.from('file-bytes') }]
      },
      'mix1'
    )

    expect(raw).toContain('Content-Type: multipart/mixed; boundary="mix1"\r\n')
    const parts = splitMultipart(raw, 'mix1')
    expect(parts).toHaveLength(2)
    expect(parts[0]).toContain('Content-Type: text/html; charset="UTF-8"')
    expect(decodeBase64Part(parts[0] ?? '')).toBe(html)
    expect(parts[1]).toContain('Content-Disposition: attachment; filename="report.txt"')
    expect(decodeBase64Part(parts[1] ?? '')).toBe('file-bytes')
  })

  it('builds multipart/alternative with text/plain first and text/html second', () => {
    const body = 'Plain fallback — €42'
    const html = '<p>Rich <b>HTML</b> — €42</p>'
    const raw = buildMimeMessage({ ...baseDraft, body, html }, 'altbound')

    expect(raw).toContain('Content-Type: multipart/alternative; boundary="altbound"\r\n')
    const parts = splitMultipart(raw, 'altbound')
    expect(parts).toHaveLength(2)
    expect(parts[0]).toContain('Content-Type: text/plain; charset="UTF-8"')
    expect(decodeBase64Part(parts[0] ?? '')).toBe(body)
    expect(parts[1]).toContain('Content-Type: text/html; charset="UTF-8"')
    expect(decodeBase64Part(parts[1] ?? '')).toBe(html)
    expect(raw.indexOf('text/plain')).toBeLessThan(raw.indexOf('text/html'))
  })

  it.each([
    ['regular boundary', 'seed123', 'alt-seed123'],
    ['alt-prefixed boundary', 'alt-seed123', 'inner-alt-seed123']
  ])(
    'nests multipart/alternative inside multipart/mixed with non-prefix boundaries (%s)',
    (_label, outer, expectedInner) => {
      const raw = buildMimeMessage(
        {
          ...baseDraft,
          body: 'Plain text',
          html: '<p>HTML text</p>',
          attachments: [{ name: 'a.pdf', data: Buffer.from('PDF') }]
        },
        outer
      )

      expect(outer.startsWith(expectedInner)).toBe(false)
      expect(expectedInner.startsWith(outer)).toBe(false)
      expect(raw).toContain(`Content-Type: multipart/mixed; boundary="${outer}"\r\n`)
      const outerParts = splitMultipart(raw, outer)
      expect(outerParts).toHaveLength(2)
      expect(outerParts[0]).toContain(
        `Content-Type: multipart/alternative; boundary="${expectedInner}"`
      )
      const altParts = splitMultipart(outerParts[0] ?? '', expectedInner)
      expect(altParts).toHaveLength(2)
      expect(altParts[0]).toContain('Content-Type: text/plain; charset="UTF-8"')
      expect(decodeBase64Part(altParts[0] ?? '')).toBe('Plain text')
      expect(altParts[1]).toContain('Content-Type: text/html; charset="UTF-8"')
      expect(decodeBase64Part(altParts[1] ?? '')).toBe('<p>HTML text</p>')
      expect(outerParts[1]).toContain('filename="a.pdf"')
      expect(decodeBase64Part(outerParts[1] ?? '')).toBe('PDF')
    }
  )
})

describe('gmail-html-body helpers', () => {
  it('escapes HTML special characters', () => {
    expect(escapeHtml(`A & B <script>"hi" 'there'</script>`)).toBe(
      'A &amp; B &lt;script&gt;&quot;hi&quot; &#39;there&#39;&lt;/script&gt;'
    )
  })

  it('inserts fragments before the last closing </body> tag or appends when absent', () => {
    expect(appendHtmlFragment('<p>Hello</p>', '<p>Footer</p>')).toBe('<p>Hello</p>\n<p>Footer</p>')
    expect(appendHtmlFragment('<html><body><p>Hello</p></BODY ></html>', '<p>Footer</p>')).toBe(
      '<html><body><p>Hello</p>\n<p>Footer</p>\n</BODY ></html>'
    )
    expect(appendHtmlFragment('<body><p>Literal </body></p></body>', '<p>Footer</p>')).toBe(
      '<body><p>Literal </body></p>\n<p>Footer</p>\n</body>'
    )
  })

  it('ignores </body> inside HTML comments (closed, unclosed, or comment-only)', () => {
    const trailingComment = '<body>Hello</body><!-- template marker: </body> -->'
    expect(appendHtmlFragment(trailingComment, '<p>Footer</p>')).toBe(
      '<body>Hello\n<p>Footer</p>\n</body><!-- template marker: </body> -->'
    )
    expect(withAskedByHtml(trailingComment, 'asked by Ada via Scout')).toBe(
      '<body>Hello\n<p>asked by Ada via Scout</p>\n</body><!-- template marker: </body> -->'
    )
    expect(appendHtmlFragment('<body>Hello</body><!-- </body>', '<p>Footer</p>')).toBe(
      '<body>Hello\n<p>Footer</p>\n</body><!-- </body>'
    )
    expect(appendHtmlFragment('<p>Hello</p><!-- </body> -->', '<p>Footer</p>')).toBe(
      '<p>Hello</p><!-- </body> -->\n<p>Footer</p>'
    )
  })

  it('ignores </body> and > inside quoted attributes without misparsing unquoted apostrophes', () => {
    expect(
      appendHtmlFragment('<div data-x="a > b" data-end="</body>">Hi</div>', '<p>Footer</p>')
    ).toBe('<div data-x="a > b" data-end="</body>">Hi</div>\n<p>Footer</p>')
    expect(
      appendHtmlFragment(
        '<body><div data-note=it\'s data-end="</body>">Hi</div></body>',
        '<p>Footer</p>'
      )
    ).toBe('<body><div data-note=it\'s data-end="</body>">Hi</div>\n<p>Footer</p>\n</body>')
  })

  it('ignores </body> inside raw-text elements while handling self-closing tags', () => {
    expect(appendHtmlFragment('<script>const s = "</body>";</script>', '<p>Footer</p>')).toBe(
      '<script>const s = "</body>";</script>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<style>/* </body> */</style>', '<p>Footer</p>')).toBe(
      '<style>/* </body> */</style>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<textarea></body></textarea>', '<p>Footer</p>')).toBe(
      '<textarea></body></textarea>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<title></body></title>', '<p>Footer</p>')).toBe(
      '<title></body></title>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<title/><body>Hi</body>', '<p>Footer</p>')).toBe(
      '<title/><body>Hi\n<p>Footer</p>\n</body>'
    )
  })

  it('adds XSS-escaped asked-by attribution idempotently', () => {
    const line = 'asked by Alice <img src=x> & Bob via Scout'
    const once = withAskedByHtml('<html><body><p>Draft</p></body></html>', line)
    expect(once).toBe(
      '<html><body><p>Draft</p>\n<p>asked by Alice &lt;img src=x&gt; &amp; Bob via Scout</p>\n</body></html>'
    )
    expect(withAskedByHtml(once, line)).toBe(once)
    expect(withAskedByHtml('<p>ASKED BY CAROL VIA SCOUT</p>', 'asked by Carol via Scout')).toBe(
      '<p>ASKED BY CAROL VIA SCOUT</p>'
    )
    expect(withAskedByHtml('<p>Draft</p>', null)).toBe('<p>Draft</p>')
  })

  it('escapes sender headers and body in quotedHtml and forwardedHtml', () => {
    const message: Message = {
      id: 'm1',
      threadId: 't1',
      payload: {
        headers: [
          { name: 'From', value: 'Eve <eve@example.com>' },
          { name: 'Date', value: 'Mon, 1 Jan 2026 <now>' },
          { name: 'Subject', value: 'A & B <alert>' },
          { name: 'To', value: 'Ada <ada@example.com>' },
          { name: 'Cc', value: 'Sam <sam@example.com>' }
        ]
      }
    }
    const quoted = quotedHtml(message, 'Line 1 <script>\nLine 2 & more')
    expect(quoted).toBe(
      '<div class="gmail_quote"><div>On Mon, 1 Jan 2026 &lt;now&gt;, Eve &lt;eve@example.com&gt; wrote:</div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">Line 1 &lt;script&gt;<br>Line 2 &amp; more</blockquote></div>'
    )

    const fwd = forwardedHtml(message, 'Body <b>bold</b>\nNext')
    expect(fwd).toContain('---------- Forwarded message ---------')
    expect(fwd).toContain('From: Eve &lt;eve@example.com&gt;')
    expect(fwd).toContain('Subject: A &amp; B &lt;alert&gt;')
    expect(fwd).toContain('Cc: Sam &lt;sam@example.com&gt;')
    expect(fwd).toContain('Body &lt;b&gt;bold&lt;/b&gt;<br>Next')
  })
})

describe('google.gmail.draft bot attribution for HTML drafts', () => {
  it('appends escaped asked-by attribution to HTML drafts and fetches askedBy once', async () => {
    hoisted.uploaded.length = 0
    hoisted.askedBy.mockReset()
    hoisted.askedBy.mockResolvedValue('asked by Carol <carol@x.com> via Scout')
    const draftMethod = GOOGLE_WRITE_METHODS[0]
    const context: RpcContext = Object.create(null)

    const parsed = draftMethod.params.parse({
      to: ['recipient@example.com'],
      subject: 'Update',
      body: 'Plain summary',
      html: '<html><body><p>Rich summary</p></body></html>'
    })
    const view = await draftMethod.handler(parsed, context)

    expect(hoisted.askedBy).toHaveBeenCalledTimes(1)
    expect(view.bodyParts).toEqual(['text/plain', 'text/html'])
    const uploaded = hoisted.uploaded[0] ?? ''
    const rfc822 = uploaded.slice(uploaded.indexOf('Content-Type: message/rfc822\r\n\r\n') + 32)
    const boundary = /boundary="([^"]+)"/.exec(rfc822)?.[1] ?? ''
    const parts = splitMultipart(rfc822, boundary)
    expect(decodeBase64Part(parts[0] ?? '')).toContain('asked by Carol <carol@x.com> via Scout')
    expect(decodeBase64Part(parts[1] ?? '')).toContain(
      '<p>asked by Carol &lt;carol@x.com&gt; via Scout</p>\r\n</body>'
    )
  })
})
