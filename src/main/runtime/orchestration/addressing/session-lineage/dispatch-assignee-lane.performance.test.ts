import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { StructuredAgentSessionTaskQueue } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-task-queue'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_LOCATION } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { writeInDispatchAssigneeLane } from './dispatch-assignee-lane'

// Guards #52914: Dispatch attempts that expire behind a held chat lane must not each stay queued there.
const SESSION = testOrcaSessionId('8d2b4f61-3a7c-4e09-b5d8-1f6a9c3e7b20')
const ASSIGNEE = { handle: formatOrcaSessionAddress(SESSION), processIncarnation: null }
const DEADLINE_MS = 60_000

function laneHost() {
  const queue = new StructuredAgentSessionTaskQueue()
  const serialize = vi.fn(<T>(sessionId: string, task: () => Promise<T>) =>
    queue.serialize(sessionId, task)
  )
  const record = { sessionId: SESSION, location: HOST_TEST_LOCATION }
  const store = {
    getConversation: (id: string) => (id === SESSION ? record : null),
    listConversations: () => [record],
    getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [SESSION] })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lane helper reads only deps.store's record reader and serialize; a partial host stands in for both.
  const host = { deps: { store }, serialize } as unknown as StructuredAgentSessionHost
  return { host, serialize, queue }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.useRealTimers()
})

describe('custody writes waiting on a held chat lane', () => {
  it.each([100, 1_000])(
    'queues one lane turn for %i attempts that expire, and none of them writes later',
    async (attempts) => {
      const { host, serialize, queue } = laneHost()
      setStructuredAgentSessionHost(host)
      let release: (() => void) | undefined
      const held = queue.serialize(SESSION, () => new Promise<void>((r) => (release = r)))
      const write = vi.fn(() => 'written')
      const refused = Array.from({ length: attempts }, () =>
        writeInDispatchAssigneeLane(ASSIGNEE, Date.now() + DEADLINE_MS, write).catch(
          (error: { code?: string }) => error.code
        )
      )
      await vi.advanceTimersByTimeAsync(DEADLINE_MS)
      expect(new Set(await Promise.all(refused))).toEqual(
        new Set(['dispatch_preamble_undelivered'])
      )
      expect(serialize).toHaveBeenCalledTimes(1)

      release?.()
      await held
      await expect(
        writeInDispatchAssigneeLane(ASSIGNEE, Date.now() + DEADLINE_MS, write)
      ).resolves.toBe('written')
      expect(write).toHaveBeenCalledTimes(1)
    }
  )
})
