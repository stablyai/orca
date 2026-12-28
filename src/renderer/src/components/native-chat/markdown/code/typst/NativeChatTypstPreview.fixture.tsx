import type { CSSProperties } from 'react'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { NativeChatCodeBlock } from '../NativeChatCodeBlock'

const SCHEDULE = `#table(
  columns: (1fr, 1fr, 1fr),
  align: (left, right, right),
  table.header([*Stage*], [*Before*], [*After*]),
  [Read files], [420 ms], [180 ms],
  [Typecheck], [2.1 s], [0.9 s],
  [Bundle], [5.4 s], [3.2 s],
)
The saving is $ Delta t = sum_(i=1)^n (b_i - a_i) = 3.64 "s" $
#grid(columns: 3, gutter: 8pt,
  rect(width: 100%, inset: 8pt, radius: 4pt)[_Read_ first],
  rect(width: 100%, inset: 8pt, radius: 4pt, fill: theme.blue.transparentize(80%))[*Check* next],
  circle(radius: 14pt),
)`

const TERMINAL_COLORS: CSSProperties & Record<`--${string}`, string> = {
  '--chat-source-background': '#002b36',
  '--chat-source-foreground': '#93a1a1',
  '--chat-canvas-mix': '0%'
}

const block = (code: string, textSize = '') => (
  <div className={`native-chat-appearance bg-background p-4 text-sm ${textSize}`}>
    <NativeChatCodeBlock language="typst">{code}</NativeChatCodeBlock>
  </div>
)
const drawn = async (frame: HTMLElement): Promise<void> => {
  const deadline = performance.now() + 20_000
  while (
    !frame.querySelector('[data-native-chat-typst-drawing], [data-native-chat-code-block] p')
  ) {
    if (performance.now() > deadline) {
      throw new Error('Typst did not answer')
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

export const drawing = defineFixture({
  width: 736,
  render: () => block(SCHEDULE),
  interact: drawn
})
export const narrow = defineFixture({
  width: 300,
  render: () => block(SCHEDULE),
  interact: drawn
})
export const largeText = defineFixture({
  width: 736,
  render: () => block(SCHEDULE, '[--chat-font-size:20px] [--chat-ui-font-size:20px]'),
  interact: drawn
})
/** Match Terminal: the chat takes a terminal theme's own text and background. */
export const terminalColors = defineFixture({
  width: 736,
  render: () => (
    <div
      className="native-chat-appearance bg-chat-canvas p-4 text-sm"
      data-native-chat-scheme="dark"
      style={TERMINAL_COLORS}
    >
      <NativeChatCodeBlock language="typst">{SCHEDULE}</NativeChatCodeBlock>
    </div>
  ),
  interact: drawn
})
export const mistake = defineFixture({
  width: 560,
  render: () => block('#tabel(columns: 2)[a][b]'),
  interact: drawn
})
export const endless = defineFixture({
  width: 560,
  render: () =>
    block(
      '#let n = 0\n#for a in range(9000) { for b in range(9000) { for c in range(9000) { n += 1 } } }\n#n'
    ),
  interact: drawn
})
export const otherScript = defineFixture({
  width: 560,
  render: () => block('= 日本語の見出し'),
  interact: drawn
})
export const tooLong = defineFixture({
  width: 560,
  render: () => <div className="h-40 overflow-hidden">{block(`// ${'long '.repeat(20_001)}`)}</div>,
  interact: drawn
})
