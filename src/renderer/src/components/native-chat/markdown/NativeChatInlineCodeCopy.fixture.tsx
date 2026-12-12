import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatMarkdown } from './NativeChatMarkdown'

const CONTENT = [
  '`pnpm install` starts the line, so its bubble must clear the clipped top edge.',
  '',
  'Run `pnpm check:changed` before pushing; the linked [`docs`](https://example.com) and the chip [`src/main.ts`](file:///repo/src/main.ts) open instead.',
  '',
  '```',
  'echo fenced code keeps its own copy button',
  '```',
  '',
  '| Command | Purpose |',
  '| --- | --- |',
  '| `pnpm dev` | Start the app |',
  '| `pnpm test` | Last row sits on the scroller bottom edge |'
].join('\n')

// Exposed for the headless probe that checks what each click copied.
function setup(): void {
  const copies: string[] = []
  Reflect.set(window, '__inlineCodeCopies', copies)
  window.api.ui.writeClipboardText = async (text: string) => {
    copies.push(text)
  }
}

// The transcript clips its overflow, so a bubble above line one would vanish.
const render = (): React.JSX.Element => (
  <div className="overflow-hidden bg-background text-foreground" style={{ fontSize: '13px' }}>
    <NativeChatMarkdown variant="document" content={CONTENT} />
  </div>
)

export const idle = defineFixture({ width: 420, setup, render })

const clickCode = (selector: string) => (frame: HTMLElement) => {
  frame.querySelector<HTMLElement>(selector)?.click()
}

export const copiedFirstLine = defineFixture({
  width: 420,
  setup,
  render,
  interact: clickCode('p code')
})

// Tables scroll horizontally, so a bubble inside them would clip and flash a vertical scrollbar.
export const copiedTableRow = defineFixture({
  width: 420,
  setup,
  render,
  interact: clickCode('tr:last-child code')
})
