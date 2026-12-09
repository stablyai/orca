import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { NativeChatWorkingStatus } from '../../conversation/turns/NativeChatWorkingStatus'
import { NativeChatUserBubble } from '../rows/NativeChatUserBubble'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

const noop = (): void => {}

function HarnessSwitchTranscript(): React.JSX.Element {
  return (
    <div className="native-chat-appearance flex flex-col gap-5 bg-chat-pane px-6 py-5 text-chat-foreground">
      <div className="flex flex-col items-end gap-5">
        <NativeChatUserBubble>
          Trace why the retry loop skips backoff on 429 responses.
        </NativeChatUserBubble>
        <div className="w-full">
          <NativeChatWorkingStatus startedAt={1} workedSeconds={9} onToggleExpanded={noop} />
        </div>
      </div>
      <p className="text-sm text-chat-foreground">
        Found it in the transport middleware: 429 responses match the generic non-2xx branch before
        reading Retry-After.
      </p>
      <NativeChatNoticeRow
        block={{
          type: 'text',
          text: 'Switched from Claude to Codex',
          presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
          harnessSwitch: {
            fromAgent: 'claude',
            toAgent: 'codex',
            toModel: 'gpt-6.2-sol'
          }
        }}
      />
      <div className="flex flex-col items-end gap-5">
        <NativeChatUserBubble>
          Implement the Retry-After fix and add a regression test for capped jitter.
        </NativeChatUserBubble>
        <div className="w-full">
          <NativeChatWorkingStatus startedAt={2} workedSeconds={14} onToggleExpanded={noop} />
        </div>
      </div>
      <p className="text-sm text-chat-foreground">
        Updated the 429 branch to honor Retry-After with bounded jitter and added a test covering
        header parsing and upper-bound clamping.
      </p>
    </div>
  )
}

export const transcript = defineFixture({
  width: 580,
  render: () => <HarnessSwitchTranscript />
})
