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
      <div className="flex flex-col items-end gap-5">
        <NativeChatUserBubble>{prompt}</NativeChatUserBubble>
        <div className="w-full">
          <NativeChatWorkingStatus
            startedAt={1}
            workedSeconds={seconds}
            onToggleExpanded={noop}
            compactionBelow={compacts}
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

/** Repeated compactions, with a turn that doesn't compact between them for its bar's rule. */
function Transcript(): React.JSX.Element {
  return (
    <div className="native-chat-appearance flex flex-col gap-5 bg-chat-pane px-6 py-5 text-chat-foreground">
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
