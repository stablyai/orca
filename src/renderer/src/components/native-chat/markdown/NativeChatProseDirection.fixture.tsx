import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatMarkdown } from './NativeChatMarkdown'
import { NativeChatCodeBlock } from './code/NativeChatCodeBlock'

const PARAGRAPHS = [
  'سلام دنیا؛ آماده‌ای؟',
  'مرحباً بالعالم؛ كيف حالك؟',
  'Hello, world! Ready?',
  'سلام **Orca**؛ نسخه 2 آماده است.',
  '❓ Q1 — **رابطهٔ بورسیه و اپلای عادی:** قاعدهٔ واقعی چیست؟',
  '`npm test` را اجرا کنید.',
  'The plain text is clean «دي» and moving on.'
]
const DIRECTIONS = ['rtl', 'rtl', 'ltr', 'rtl', 'rtl', 'rtl', 'ltr'] as const

function ProseDirectionChat(): React.JSX.Element {
  return (
    <div className="native-chat-appearance space-y-4 p-4">
      {['user', 'assistant'].map((role) => (
        <div key={role} data-bidi-role={role}>
          <NativeChatMarkdown variant="document" content={PARAGRAPHS.join('\n\n')} />
        </div>
      ))}
      <div data-bidi-list>
        <NativeChatMarkdown
          variant="document"
          content={
            '- Skill ها را باز می‌کند.\n- Plan هم Skill نیست و یک گزینه است.\n- **Run Immediately** را انتخاب کن (نه Ask Before Running).'
          }
        />
      </div>
      <div data-bidi-compact>
        <NativeChatMarkdown
          variant="compact"
          content={'# Q2 — پرسش فارسی\n\nQ2 — ادامهٔ متن فارسی؟\n\nEnglish stays left.'}
        />
      </div>
      <NativeChatMarkdown
        variant="document"
        renderCodeBlock={NativeChatCodeBlock}
        content={
          '```sh\nnpm test -- --name="سلام"\n```\n\n> سلام دنیا\n\n- سلام دنیا\n- Hello world\n\n# سلام دنیا\n\n| فارسی | English |\n| --- | --- |\n| سلام | Hello |'
        }
      />
    </div>
  )
}

function assertAligned(element: Element, direction: 'ltr' | 'rtl'): void {
  const range = document.createRange()
  range.selectNodeContents(element)
  const content = range.getBoundingClientRect()
  const block = element.getBoundingClientRect()
  if (content.width === 0 || block.width === 0) {
    throw new Error(`No layout for: ${element.textContent}`)
  }
  const style = getComputedStyle(element)
  const gap =
    direction === 'rtl'
      ? block.right -
        content.right -
        Number.parseFloat(style.paddingRight) -
        Number.parseFloat(style.borderRightWidth)
      : content.left -
        block.left -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.borderLeftWidth)
  if (Math.abs(gap) > 2) {
    throw new Error(`Expected ${direction} alignment: ${element.textContent}`)
  }
}

function characterLeft(element: Element, offset: number): number {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode
    const length = node.textContent!.length
    if (offset < length) {
      const range = document.createRange()
      range.setStart(node, offset)
      range.setEnd(node, offset + 1)
      return range.getBoundingClientRect().left
    }
    offset -= length
  }
  throw new Error('Missing character')
}

export const preview = defineFixture({ width: 640, render: () => <ProseDirectionChat /> })

// These checks need Chromium's Unicode layout engine; DOM simulators cannot catch BiDi regressions.
export const direction = defineFixture({
  width: 640,
  render: () => <ProseDirectionChat />,
  interact: async (frame) => {
    for (const role of ['user', 'assistant']) {
      const paragraphs = frame.querySelectorAll(`[data-bidi-role="${role}"] p`)
      if (paragraphs.length !== DIRECTIONS.length) {
        throw new Error('Missing Markdown paragraphs')
      }
      paragraphs.forEach((p, index) => assertAligned(p, DIRECTIONS[index]))
      for (const index of [0, 1, 3]) {
        const p = paragraphs[index]
        if (characterLeft(p, p.textContent!.length - 1) >= characterLeft(p, 0)) {
          throw new Error('RTL sentence punctuation moved to the right')
        }
      }
      const mixed = paragraphs[3]
      const orca = mixed.textContent!.indexOf('Orca')
      if (characterLeft(mixed, orca) >= characterLeft(mixed, orca + 3)) {
        throw new Error('English run reversed inside Persian')
      }
    }
    for (const item of frame.querySelectorAll('[data-bidi-list] li')) {
      if (characterLeft(item, 0) <= characterLeft(item, item.textContent!.length - 1)) {
        throw new Error('A Persian list item that starts with English reads left to right')
      }
    }
    assertAligned(frame.querySelector('h1')!, 'rtl')
    const compact = frame.querySelectorAll('[data-bidi-compact] .comment-md-p')
    assertAligned(compact[0], 'rtl')
    assertAligned(compact[1], 'ltr')
    frame
      .querySelectorAll('th, td')
      .forEach((cell, index) => assertAligned(cell, index % 2 === 0 ? 'rtl' : 'ltr'))
    const code = frame.querySelector('pre')!
    if (getComputedStyle(code).direction !== 'ltr') {
      throw new Error('Code direction changed')
    }
    assertAligned(code, 'ltr')
  }
})
