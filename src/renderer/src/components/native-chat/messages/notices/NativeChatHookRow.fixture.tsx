import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { hookOutcomeRowBody } from '#shared/agent-session/journal/agent-session-hook-outcome'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

const REASONS = [
  'Run the tests before you finish.',
  'Two checks are still red.\nFix the lint error in src/shipping/rates.ts, then run the shipping tests again.'
]

function Hooks(): React.JSX.Element {
  return (
    <div className="native-chat-appearance bg-chat-pane p-4">
      {REASONS.map((reason) => (
        <NativeChatNoticeRow
          key={reason}
          messageId={reason}
          block={{ type: 'text', ...hookBlock(reason) }}
        />
      ))}
    </div>
  )
}

function hookBlock(reason: string): { text: string; presentation?: string; tone?: string } {
  const { text, presentation, tone } = hookOutcomeRowBody('sent-back', [reason])
  return { text, presentation, tone }
}

export const atRest = defineFixture({ width: 620, render: () => <Hooks /> })
export const narrowOpen = defineFixture({
  width: 360,
  render: () => <Hooks />,
  interact: (frame) => {
    frame.querySelector<HTMLElement>('[aria-expanded]')?.click()
  }
})
