import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { CodexStructuredSessionEvent } from '../../../codex/structured/session-lifecycle/codex-structured-session-state'
import { setCodexOrchestrationBridge } from '../../../mcp-servers/orchestration-bridge/orchestration-bridge-slot'
import { structuredAgentRuntimeRegistration } from './structured-agent-runtime-registrations'

type AdapterDeps = { onEvent: (event: CodexStructuredSessionEvent) => void }
const built = vi.hoisted((): { deps: unknown[] } => ({ deps: [] }))
// Starting a real session needs a Codex process; this keeps what the registration hands the adapter.
vi.mock('../../../codex/structured/session-lifecycle/codex-structured-session-adapter', () => ({
  CodexStructuredSessionAdapter: class {
    constructor(deps: unknown) {
      built.deps.push(deps)
    }
  }
}))

afterEach(() => setCodexOrchestrationBridge(null))

it("ends a chat's bridge access when its Codex session ends", () => {
  const revokeSession = vi.fn()
  setCodexOrchestrationBridge({
    offers: async () => true,
    serverFor: () => Promise.reject(new Error('unused')),
    isServing: () => true,
    revokeSession
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: building the adapter only stores these.
  const context = {
    deps: {},
    followUps: {},
    host: () => null,
    environment: {},
    journalDatabase: { readers: null },
    deliverLifecycle: () => {}
  } as never
  structuredAgentRuntimeRegistration('codex')!.createAdapter(context)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mock above recorded the adapter's own deps.
  const { onEvent } = built.deps[0] as AdapterDeps
  onEvent({ type: 'ended', sessionId: 'chat', reason: 'exit' })
  expect(revokeSession).toHaveBeenLastCalledWith('chat', undefined)
  onEvent({
    type: 'ended',
    sessionId: 'chat',
    reason: 'exit',
    failure: agentSessionFailureFact('hostFault'),
    cause: 'unexpected-exit',
    fence: 7,
    acquisitionGeneration: '1',
    observedAt: 0
  })
  expect(revokeSession).toHaveBeenLastCalledWith('chat', 7)
})
