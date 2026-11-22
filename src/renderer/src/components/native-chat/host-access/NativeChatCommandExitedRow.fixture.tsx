import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NATIVE_CHAT_APPEARANCE_ROOT_CLASS } from '../appearance/native-chat-appearance-style'
import { NativeChatNoticeRow } from '../messages/notices/NativeChatNoticeRow'
import { NativeChatHostSetupContext, type NativeChatHostSetup } from './native-chat-host-setup'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'

// What Claude's start shows when Settings → Agents → Claude → Command is `cc`, which runs the C
// compiler: the stock words before, the named Command and its one-click reset after.
const STDERR = "exit code 1\nclang: error: unknown argument: '--output-format'"
const SETUP: NativeChatHostSetup = {
  signIn: null,
  install: null,
  resetCommand: { busy: false, run: () => {} }
}

function Row({ id, fact }: { id: string; fact: Parameters<typeof agentSessionFailureWords>[0] }) {
  const words = agentSessionFailureWords(fact, { agentName: 'Claude', surface: 'row' })
  return (
    <NativeChatNoticeRow
      agentName="Claude"
      messageId={id}
      block={{ type: 'text', tone: 'error', text: words.text, failure: words.failure }}
    />
  )
}

function CommandExitedRows() {
  const detail = { text: STDERR, audience: 'log' as const }
  return (
    <NativeChatHostSetupContext.Provider value={SETUP}>
      <div className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} space-y-4 p-3`}>
        <Row id="before" fact={agentSessionFailureFact('providerStartFailed', { detail })} />
        <Row
          id="after"
          fact={agentSessionFailureFact('agentCommandExited', { detail, agentCommand: 'cc' })}
        />
      </div>
    </NativeChatHostSetupContext.Provider>
  )
}

export const beforeAndAfter520 = defineFixture({ width: 520, render: () => <CommandExitedRows /> })
export const beforeAndAfter360 = defineFixture({ width: 360, render: () => <CommandExitedRows /> })
