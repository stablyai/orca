import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { AGENT_SESSION_THOUGHT_ONLY_NOTICE } from '../../../../../../shared/agent-session/journal/agent-session-turn-notice'
import { structuredAgentSessionStatusBlock } from '../../../../../../shared/agent-session/view/structured-agent-session-status-block'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

function transcript(showWarning: boolean) {
  return defineFixture({
    width: 480,
    render: () => (
      <div className="native-chat-appearance space-y-3 bg-chat-pane p-4">
        <p className="text-sm">Summarize this document in one sentence.</p>
        <p className="text-xs text-chat-foreground-faint">Thinking completed</p>
        {showWarning && (
          <NativeChatNoticeRow
            block={structuredAgentSessionStatusBlock(AGENT_SESSION_THOUGHT_ONLY_NOTICE)}
          />
        )}
      </div>
    )
  })
}

export const before = transcript(false)
export const after = transcript(true)
