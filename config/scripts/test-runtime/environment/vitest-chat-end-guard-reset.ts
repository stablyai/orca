// A runtime built with a profile store installs process-wide chat-end guards; files sharing a worker
// must not inherit them. Both live in modules light enough to load for every test file.
import { afterAll } from 'vitest'
import { installChatCustodyGuard } from '../../../../src/main/runtime/orchestration/db/chat-custody-guard'
import { installStructuredAgentSessionTurnGate } from '../../../../src/main/native-chat/agent-session-wire/operations/structured-agent-session-turn-gate'

afterAll(() => {
  installChatCustodyGuard(null)
  installStructuredAgentSessionTurnGate(null)
})
