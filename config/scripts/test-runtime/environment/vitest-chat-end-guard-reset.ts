// A runtime built with a profile store installs process-wide chat-end guards; files sharing a worker
// must not inherit them. The custody guard imports nothing; the turn gate imports only its refusal
// type, erased at run time, so each file pays about 2 ms, though CI's graph counts ~600 shared inputs.
import { afterAll } from 'vitest'
import { installChatCustodyGuard } from '../../../../src/main/runtime/orchestration/db/chat-custody-guard'
import { installStructuredAgentSessionTurnGate } from '../../../../src/main/native-chat/agent-session-wire/operations/structured-agent-session-turn-gate'

afterAll(() => {
  installChatCustodyGuard(null)
  installStructuredAgentSessionTurnGate(null)
})
