import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'
import {
  NativeChatOrcaStopContext,
  type NativeChatOrcaStopView
} from './native-chat-orca-stop-context'

const CASES: { agent: string; failure: AgentSessionFailureFact; continues: boolean }[] = [
  {
    agent: 'Codex',
    failure: agentSessionFailureFact('providerResponseFailed', { replyEnd: 'contextCompacts' }),
    continues: true
  },
  { agent: 'Codex', failure: agentSessionFailureFact('contextFull'), continues: false },
  {
    agent: 'DeepSeek Harness',
    failure: agentSessionFailureFact('providerResponseFailed', { replyEnd: 'outputLimit' }),
    continues: true
  },
  {
    agent: 'OpenCode',
    failure: agentSessionFailureFact('providerResponseFailed', { replyEnd: 'declined' }),
    continues: false
  }
]

const ENDS: NativeChatOrcaStopView = {
  hostLabel: null,
  remoteHost: false,
  continueAvailable: false,
  offeredTurnItemId: null,
  continueNow: () => {},
  usageLimitTurnItemId: null,
  continueUsageLimit: () => {}
}
const CONTINUES: NativeChatOrcaStopView = {
  ...ENDS,
  continuableReply: { rowId: 'row', onContinue: () => {} }
}

function Notices(): React.JSX.Element {
  return (
    <div className="native-chat-appearance space-y-3 bg-chat-pane p-4">
      {CASES.map(({ agent, failure, continues }) => (
        <NativeChatOrcaStopContext.Provider
          key={failure.replyEnd ?? failure.kind}
          value={continues ? CONTINUES : ENDS}
        >
          <NativeChatNoticeRow
            messageId="row"
            agentName={agent}
            block={{
              type: 'text',
              tone: 'error',
              ...agentSessionFailureWords(failure, { agentName: agent, surface: 'row' }),
              providerFrame: {
                provider: 'codex',
                kind: 'notification:error',
                payload: { head: '{}', byteLength: 2, digest: 'fixture', truncated: false }
              }
            }}
          />
        </NativeChatOrcaStopContext.Provider>
      ))}
    </div>
  )
}

export const reasons = defineFixture({ width: 620, render: () => <Notices /> })
export const reasonsNarrow = defineFixture({ width: 360, render: () => <Notices /> })
