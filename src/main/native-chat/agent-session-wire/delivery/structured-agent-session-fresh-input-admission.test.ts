// A send must never reach a live child launched under other read-only enforcement than the chat now
// asks for, even while that child still owes work (a turn still open right after `worker_done`).
import { describe, expect, it } from 'vitest'
import {
  createFreshInputAdmission,
  readOnlyRefreshDue
} from './structured-agent-session-fresh-input-admission'
import type { StructuredAgentSessionDeliveryLoopDeps } from './structured-agent-session-delivery-loop-deps'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'

function admission(childReadOnly: boolean, sessionReadOnly: boolean) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission reads only these deps
  const deps = {
    serialize: (_id: string, task: () => Promise<unknown>) => task(),
    adapter: {},
    readOnlySession: () => sessionReadOnly,
    // The child still owes work: its turn is open.
    retainedWork: async () => true
  } as unknown as StructuredAgentSessionDeliveryLoopDeps
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a ready child; admission reads its fence, permission mode and read-only launch
  const child = {
    phase: 'ready',
    fence: 1,
    generation: 'g1',
    readOnly: childReadOnly
  } as StructuredAgentSessionProviderChild
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission reads only the id
  const next = { clientMessageId: 'm1' } as AgentJournalSubmission
  const admit = createFreshInputAdmission(
    deps,
    's1',
    next,
    () => child,
    async () => undefined,
    async () => 'not-due'
  )
  const sent: string[] = []
  const result = admit(
    (mode) => {
      sent.push(mode)
      return { kind: 'sent', response: Promise.resolve() }
    },
    undefined,
    async () => ({ kind: 'message', role: 'user', blocks: [] })
  )
  return { deps, child, result, sent }
}

describe('fresh input admission under read-only enforcement', () => {
  it.each([
    ['a writable follow-up into a read-only child', true, false],
    ['a --readonly dispatch into a writable child', false, true]
  ])('refuses %s while it owes work', async (_label, childReadOnly, sessionReadOnly) => {
    const { deps, child, result, sent } = admission(childReadOnly, sessionReadOnly)
    expect(await result).toEqual({ kind: 'acquire', reason: 'read-only' })
    expect(sent).toEqual([])
    expect(await readOnlyRefreshDue(deps, 's1', 'm1', child)).toBe('pending')
    deps.retainedWork = async () => false
    expect(await readOnlyRefreshDue(deps, 's1', 'm1', child)).toBe('due')
  })

  it('admits a send into a child launched under the same enforcement', async () => {
    const { result, sent } = admission(true, true)
    expect((await result).kind).toBe('sent')
    expect(sent).toEqual(['own'])
  })
})
