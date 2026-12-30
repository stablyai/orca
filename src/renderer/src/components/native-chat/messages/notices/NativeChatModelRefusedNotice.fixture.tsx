import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

const REFUSAL_REPORT =
  "API Error: Opus 5.6's safeguards flagged this message (https://www.anthropic.com/legal/aup). This sometimes happens with safe, normal conversations. Claude Code can't respond to this message with Opus 5.6.\n\nTry rephrasing the request in a new session or change your model."

export const modelRefused = defineFixture({
  width: 620,
  render: () => (
    <div className="native-chat-appearance p-4">
      <NativeChatNoticeRow
        agentName="Claude"
        block={{
          type: 'text',
          tone: 'error',
          ...agentSessionFailureWords(
            agentSessionFailureFact('providerSafetyStopped', {
              modelRefused: true,
              detail: {
                text: "Opus 5.6's safeguards flagged this message. This sometimes happens with safe, normal conversations. Claude Code can't respond to this message with Opus 5.6. Try rephrasing the request in a new session or change your model.",
                audience: 'person'
              }
            }),
            { agentName: 'Claude', surface: 'row' }
          ),
          providerFrame: {
            provider: 'claude',
            kind: 'message:assistant',
            payload: {
              head: REFUSAL_REPORT,
              byteLength: REFUSAL_REPORT.length,
              digest: 'synthetic',
              truncated: false
            }
          }
        }}
      />
    </div>
  )
})
