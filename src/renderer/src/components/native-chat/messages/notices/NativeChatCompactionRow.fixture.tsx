import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatWorkingStatus } from '../../conversation/turns/NativeChatWorkingStatus'
import { NativeChatUserBubble } from '../rows/NativeChatUserBubble'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

const noop = (): void => {}

/** One turn as the transcript draws it: prompt, settled bar, then a compaction row or the reply. */
function Turn({
  prompt,
  seconds,
  compacts,
  reply
}: {
  prompt: string
  seconds: number
  compacts: boolean
  reply: string
}): React.JSX.Element {
  return (
    <>
      <div className="flex flex-col items-end gap-4">
        <NativeChatUserBubble>{prompt}</NativeChatUserBubble>
        <div className="w-full">
          <NativeChatWorkingStatus
            startedAt={1}
            workedSeconds={seconds}
            onToggleExpanded={noop}
            joinsBelow={compacts}
          />
        </div>
      </div>
      {compacts ? (
        <NativeChatNoticeRow
          block={{ type: 'text', text: 'Context compacted', presentation: 'compaction' }}
        />
      ) : null}
      <p className="text-sm text-chat-foreground">{reply}</p>
    </>
  )
}

/** Repeated compactions, with a turn that does not compact between them. */
function Transcript(): React.JSX.Element {
  return (
    <div className="native-chat-appearance flex flex-col gap-4 bg-chat-pane px-6 py-5 text-chat-foreground">
      <Turn
        prompt="Can you tidy up the date helpers and add a few tests?"
        seconds={7}
        compacts
        reply="Done. Parsing now lives in one helper, and six new tests cover time zones and empty input."
      />
      <Turn
        prompt="Rename the helper to parseDay and update the callers."
        seconds={12}
        compacts={false}
        reply="Renamed it and updated the four callers. Tests still pass."
      />
      <Turn prompt="/compact" seconds={4} compacts reply="Ready when you are." />
    </div>
  )
}

export const transcript = defineFixture({ width: 560, render: () => <Transcript /> })

export const narrow = defineFixture({ width: 360, render: () => <Transcript /> })

export const details = defineFixture({
  width: 520,
  interact: async (frame) => {
    for (const button of frame.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')) {
      button.click()
    }
  },
  render: () => (
    <div className="native-chat-appearance space-y-4 bg-chat-pane p-4">
      <NativeChatNoticeRow
        block={{
          type: 'text',
          text: 'Context compacted',
          presentation: 'compaction',
          compaction: {
            evidence: {
              provider: 'Claude',
              trigger: 'auto',
              measurement: 'boundary',
              firstKeptId: 'e084b3cf'
            },
            tokensBefore: 152036,
            tokensAfter: 9812,
            summary:
              'The calendar uses Montréal time.\nTests cover both daylight saving transitions. Check the New Year boundary next.'
          }
        }}
      />
      <NativeChatNoticeRow
        block={{
          type: 'text',
          text: 'Context compacted',
          presentation: 'compaction',
          compaction: { tokensBefore: 29411, evidence: { provider: 'Codex', measurement: 'usage' } }
        }}
      />
    </div>
  )
})
