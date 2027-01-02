import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatUserBubble } from '../messages/rows/NativeChatUserBubble'
import { NativeChatMarkdown } from './NativeChatMarkdown'

const reply = (open: boolean): string =>
  [
    'The build passed and the branch is ready.',
    '',
    `<details${open ? ' open' : ''}>`,
    '<summary>Verification details</summary>',
    '',
    '- `pnpm typecheck` passed',
    '- `pnpm test` passed: 412 tests',
    '',
    'Nothing else changed.',
    '',
    '</details>',
    '',
    'The text after the fold keeps its usual spacing.'
  ].join('\n')

const render = (open: boolean) => (): React.JSX.Element => (
  <div className="bg-chat-canvas p-4 text-chat-foreground">
    <NativeChatMarkdown content={reply(open)} variant="document" className="text-sm" />
  </div>
)

export const closed = defineFixture({ width: 420, render: render(false) })

export const open = defineFixture({ width: 420, render: render(true) })

const CALLOUTS = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']
  .map((kind) => `> [!${kind}]\n> The title and body read as one block.`)
  .join('\n\n')

export const callouts = defineFixture({
  width: 420,
  render: () => (
    <div className="bg-chat-canvas p-4 text-chat-foreground">
      <NativeChatMarkdown content={CALLOUTS} variant="document" className="text-sm" />
    </div>
  )
})

export const focused = defineFixture({
  width: 420,
  render: render(false),
  interact: (frame) => {
    frame.querySelector<HTMLElement>('summary')?.focus()
  }
})

const NESTED = [
  '<details open>',
  '<summary>Ran <code>pnpm test --filter native-chat</code> and checked every fold in the reply</summary>',
  '',
  '```ts',
  'const passed = 412',
  '```',
  '',
  '> [!WARNING]',
  '> An alert inside a fold keeps its tint.',
  '',
  '<details>',
  '<summary>Inner fold</summary>',
  '',
  'Inner body.',
  '',
  '</details>',
  '',
  '</details>'
].join('\n')

export const nested = defineFixture({
  width: 420,
  render: () => (
    <div className="bg-chat-canvas p-4 text-chat-foreground">
      <NativeChatMarkdown content={NESTED} variant="document" className="text-sm" />
    </div>
  )
})

export const userBubble = defineFixture({
  width: 420,
  render: () => (
    <div className="flex justify-end bg-chat-canvas p-4">
      <NativeChatUserBubble>
        <NativeChatMarkdown content={reply(false)} variant="document" className="text-sm" />
      </NativeChatUserBubble>
    </div>
  )
})

const RTL = [
  '<details dir="rtl">',
  '<summary>تفاصيل التحقق</summary>',
  '',
  'مزيد من المعلومات',
  '',
  '</details>',
  '',
  '<details dir="rtl" open>',
  '<summary>تفاصيل التحقق</summary>',
  '',
  'مزيد من المعلومات',
  '',
  '</details>',
  '',
  '<details>',
  '<summary dir="rtl">تفاصيل التحقق</summary>',
  '',
  'مزيد من المعلومات',
  '',
  '</details>'
].join('\n')

export const rtl = defineFixture({
  width: 420,
  render: () => (
    <div className="bg-chat-canvas p-4 text-chat-foreground">
      <NativeChatMarkdown content={RTL} variant="document" className="text-sm" />
    </div>
  )
})
