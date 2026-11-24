// Ending a bot chat holds off custody writes from the moment the runtime exists: a restart that has
// not yet built a chat host still refuses a Run or Dispatch for a chat being ended.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { installChatCustodyGuard } from '../../runtime/orchestration/db/chat-custody-guard'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { CHAT_BEING_ENDED, fenceChatEnd, resetChatEndFencesForTests } from './bot-chat-end-fence'

const CHAT_ID = '5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e'
const CHAT: OrcaSessionId = isOrcaSessionId(CHAT_ID)
  ? CHAT_ID
  : expect.fail('not an Orca session id')

let db: OrchestrationDb

beforeEach(() => {
  // As after a restart: no guard yet, and no chat host built.
  installChatCustodyGuard(null)
  resetChatEndFencesForTests()
  db = new OrchestrationDb(':memory:')
})

afterEach(() => {
  db.close()
  resetChatEndFencesForTests()
})

describe('a runtime before any chat host is built', () => {
  it('refuses a Run or Dispatch for a chat being ended', () => {
    const runtime = new OrcaRuntimeService()
    runtime.setOrchestrationDb(db)
    expect(getStructuredAgentSessionHost()).toBeNull()
    fenceChatEnd([CHAT])

    expect(() =>
      db.createRun({
        objective: 'late work',
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: CHAT
      })
    ).toThrow(CHAT_BEING_ENDED)
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'late work' })
    expect(() =>
      db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: `orca_session_id:${CHAT}`,
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
    ).toThrow(CHAT_BEING_ENDED)
  })
})
