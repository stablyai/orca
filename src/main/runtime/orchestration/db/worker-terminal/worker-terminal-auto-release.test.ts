import { describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { yieldAutoReleaseToWorkingAgent } from '../../terminal-authority/release/worker-terminal-auto-release-working-yield'
import type { WorkerTerminalReleaseRuntime } from '../../terminal-authority/release/worker-terminal-release-runtime'
import { WORKER_AUTO_RELEASE_MAX_DEFERRAL_MS } from './worker-terminal-auto-release'

const PANE = 'tab-a:11111111-1111-4111-8111-111111111111'
const T0 = 1_000_000
const MIN = 60_000

function seedSettledWorker(db: OrchestrationDb, dispatchId: string) {
  db.db
    .prepare("INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, 'succeeded')")
    .run(dispatchId)
  return db.createWorkerTerminalResourceStatement({
    dispatchId,
    worktreeId: 'wt-1',
    terminalHandle: `term-${dispatchId}`,
    paneKey: PANE,
    processIncarnation: `pty-${dispatchId}:inc-1`,
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    ownership: 'owned'
  })
}

describe('worker terminal auto-release deferral bound', () => {
  it('claims a settled worker whose agent keeps working past the hard deferral bound', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const resource = seedSettledWorker(db, 'ctx-loop')
      db.armWorkerTerminalAutoReleaseStatement('ctx-loop', T0)

      // The agent works again (suspend), rests briefly (restart), and is working at every
      // deadline: each rest alone would restart the grace countdown indefinitely.
      db.suspendWorkerTerminalAutoRelease(PANE, T0 + MIN)
      db.restartWorkerTerminalAutoRelease(PANE, T0 + 2 * MIN)
      expect(db.claimDueWorkerTerminalAutoReleases(T0 + 4 * MIN, () => true)).toBe(0)
      expect(db.getWorkerTerminalResource(resource.id)?.auto_release_at).toBeNull()

      db.restartWorkerTerminalAutoRelease(PANE, T0 + 5 * MIN)
      // First suspend was at T0+1min; at T0+7min the deferral has exceeded the bound.
      expect(T0 + 7 * MIN - (T0 + MIN)).toBeGreaterThan(WORKER_AUTO_RELEASE_MAX_DEFERRAL_MS)
      expect(db.claimDueWorkerTerminalAutoReleases(T0 + 7 * MIN, () => true)).toBe(1)
      expect(db.getWorkerTerminalResource(resource.id)?.release_state).toBe('requested')
    } finally {
      db.close()
    }
  })

  it('does not let a restarted grace period outlast the deferral bound', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const resource = seedSettledWorker(db, 'ctx-restart-near-bound')
      const firstSuspend = T0 + MIN
      const expiry = firstSuspend + WORKER_AUTO_RELEASE_MAX_DEFERRAL_MS
      db.armWorkerTerminalAutoReleaseStatement('ctx-restart-near-bound', T0)
      db.suspendWorkerTerminalAutoRelease(PANE, firstSuspend)
      db.restartWorkerTerminalAutoRelease(PANE, expiry - 1000)

      expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBe(expiry)
      expect(db.claimDueWorkerTerminalAutoReleases(expiry - 1)).toBe(0)
      expect(db.claimDueWorkerTerminalAutoReleases(expiry)).toBe(1)
      expect(db.getWorkerTerminalResource(resource.id)?.release_state).toBe('requested')
    } finally {
      db.close()
    }
  })

  it('stops yielding an automatic close to a working agent once deferral expires', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const resource = seedSettledWorker(db, 'ctx-yield')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the yield reads only isWorkerAgentInTurn and getOrchestrationDb.
      const runtime = {
        isWorkerAgentInTurn: () => true,
        getOrchestrationDb: () => db
      } as unknown as WorkerTerminalReleaseRuntime
      db.armWorkerTerminalAutoReleaseStatement('ctx-yield', T0)
      db.suspendWorkerTerminalAutoRelease(PANE, T0 + MIN)
      db.restartWorkerTerminalAutoRelease(PANE, T0 + 2 * MIN)
      db.db
        .prepare("UPDATE worker_terminal_resources SET release_state = 'releasing' WHERE id = ?")
        .run(resource.id)

      // Within the bound, a working agent still yields the close.
      const yielded = yieldAutoReleaseToWorkingAgent(
        runtime,
        db.getWorkerTerminalResource(resource.id)!,
        T0 + 4 * MIN
      )
      expect(yielded.release_state).toBe('not_requested')

      db.restartWorkerTerminalAutoRelease(PANE, T0 + 5 * MIN)
      db.db
        .prepare("UPDATE worker_terminal_resources SET release_state = 'releasing' WHERE id = ?")
        .run(resource.id)
      const current = db.getWorkerTerminalResource(resource.id)!
      const proceeded = yieldAutoReleaseToWorkingAgent(runtime, current, T0 + 7 * MIN)
      expect(proceeded.release_state).toBe('releasing')
      expect(proceeded.auto_release_at).toBe(current.auto_release_at)
    } finally {
      db.close()
    }
  })

  it('keeps the deferral anchor from claim through the working yield at close', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const resource = seedSettledWorker(db, 'ctx-claim-yield')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the yield reads only isWorkerAgentInTurn and getOrchestrationDb.
      const runtime = {
        isWorkerAgentInTurn: () => true,
        getOrchestrationDb: () => db
      } as unknown as WorkerTerminalReleaseRuntime
      db.armWorkerTerminalAutoReleaseStatement('ctx-claim-yield', T0)
      db.suspendWorkerTerminalAutoRelease(PANE, T0 + MIN)
      db.restartWorkerTerminalAutoRelease(PANE, T0 + 2 * MIN)

      // Past the bound the claim goes through despite the working agent...
      expect(db.claimDueWorkerTerminalAutoReleases(T0 + 7 * MIN, () => true)).toBe(1)
      db.db
        .prepare("UPDATE worker_terminal_resources SET release_state = 'releasing' WHERE id = ?")
        .run(resource.id)

      // ...and the close-time yield must still see the expired anchor instead
      // of deferring the release back to suspended.
      const current = db.getWorkerTerminalResource(resource.id)!
      const proceeded = yieldAutoReleaseToWorkingAgent(runtime, current, T0 + 7 * MIN)
      expect(proceeded.release_state).toBe('releasing')
    } finally {
      db.close()
    }
  })

  it('claims a suspended worker past the bound even though it never rested', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const resource = seedSettledWorker(db, 'ctx-suspended')
      db.armWorkerTerminalAutoReleaseStatement('ctx-suspended', T0)
      db.suspendWorkerTerminalAutoRelease(PANE, T0 + MIN)

      // No restart (the agent never rests): the scheduler still wakes at expiry...
      expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBe(
        T0 + MIN + WORKER_AUTO_RELEASE_MAX_DEFERRAL_MS
      )
      // ...and the sweep claims the suspended row once the bound has passed.
      expect(db.claimDueWorkerTerminalAutoReleases(T0 + 7 * MIN, () => true)).toBe(1)
      expect(db.getWorkerTerminalResource(resource.id)?.release_state).toBe('requested')
      // The claimed row keeps a deadline, so Keep open still wins over the automatic close.
      expect(db.keepWorkerTerminalOpen(PANE)).toBe(1)
      expect(db.getWorkerTerminalResource(resource.id)?.release_state).toBe('retained')

      // Allow Auto-Close is a fresh countdown even after the previous bound expired.
      const allowAt = T0 + 8 * MIN
      expect(db.allowWorkerTerminalAutoClose(PANE, () => allowAt)).toBe(1)
      expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBe(allowAt + 2 * MIN)
      expect(db.claimDueWorkerTerminalAutoReleases(allowAt)).toBe(0)
    } finally {
      db.close()
    }
  })

  it('starts the bound at a close-time deferral after an idle claim', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const resource = seedSettledWorker(db, 'ctx-idle-claim')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the yield reads only isWorkerAgentInTurn and getOrchestrationDb.
      const runtime = {
        isWorkerAgentInTurn: () => true,
        getOrchestrationDb: () => db
      } as unknown as WorkerTerminalReleaseRuntime
      db.armWorkerTerminalAutoReleaseStatement('ctx-idle-claim', T0)

      // Claimed while idle: no suspend ever recorded an anchor.
      expect(db.claimDueWorkerTerminalAutoReleases(T0 + 3 * MIN, () => false)).toBe(1)
      db.db
        .prepare("UPDATE worker_terminal_resources SET release_state = 'releasing' WHERE id = ?")
        .run(resource.id)

      // Inventory recovery can reach this yield with no timer left to rearm itself.
      expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBeNull()
      const wakeTimes: (number | null)[] = []
      db.workerTerminalAutoReleaseListener = () => {
        expect(db.db.isTransaction).toBe(false)
        wakeTimes.push(db.nextWorkerTerminalAutoReleaseAtMs())
      }
      const deferAt = T0 + 4 * MIN
      const expiry = deferAt + WORKER_AUTO_RELEASE_MAX_DEFERRAL_MS
      const yielded = yieldAutoReleaseToWorkingAgent(
        runtime,
        db.getWorkerTerminalResource(resource.id)!,
        deferAt
      )
      expect(yielded.release_state).toBe('not_requested')
      expect(wakeTimes).toEqual([expiry])
      expect(db.claimDueWorkerTerminalAutoReleases(expiry - 1, () => true)).toBe(0)
      expect(db.claimDueWorkerTerminalAutoReleases(expiry, () => true)).toBe(1)

      // Past the bound measured from that deferral, the yield no longer defers.
      const proceeded = yieldAutoReleaseToWorkingAgent(
        runtime,
        db.getWorkerTerminalResource(resource.id)!,
        expiry
      )
      expect(proceeded.release_state).toBe('requested')
    } finally {
      db.close()
    }
  })

  it('keeps the suspension bound when the user allows auto-close during a turn', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const resource = seedSettledWorker(db, 'ctx-reallow-working')
      db.armWorkerTerminalAutoReleaseStatement('ctx-reallow-working', T0)
      const firstSuspend = T0 + MIN
      const expiry = firstSuspend + WORKER_AUTO_RELEASE_MAX_DEFERRAL_MS
      db.suspendWorkerTerminalAutoRelease(PANE, firstSuspend)
      expect(db.keepWorkerTerminalOpen(PANE)).toBe(1)
      expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBeNull()
      expect(db.allowWorkerTerminalAutoClose(PANE, () => null)).toBe(1)

      expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBe(expiry)
      expect(db.claimDueWorkerTerminalAutoReleases(expiry - 1, () => true)).toBe(0)
      expect(db.claimDueWorkerTerminalAutoReleases(expiry, () => true)).toBe(1)
      expect(db.getWorkerTerminalResource(resource.id)?.release_state).toBe('requested')
    } finally {
      db.close()
    }
  })

  it('starts a bound when the user allows auto-close during a turn before any suspension', () => {
    const db = new OrchestrationDb(':memory:')
    const allowAt = T0 + MIN
    const clock = vi.spyOn(Date, 'now').mockReturnValue(allowAt)
    try {
      const resource = seedSettledWorker(db, 'ctx-reallow-unanchored')
      db.armWorkerTerminalAutoReleaseStatement('ctx-reallow-unanchored', T0)
      expect(db.keepWorkerTerminalOpen(PANE)).toBe(1)
      const wakeTimes: (number | null)[] = []
      db.workerTerminalAutoReleaseListener = () => {
        expect(db.db.isTransaction).toBe(false)
        wakeTimes.push(db.nextWorkerTerminalAutoReleaseAtMs())
      }

      expect(db.allowWorkerTerminalAutoClose(PANE, () => null)).toBe(1)

      const expiry = allowAt + WORKER_AUTO_RELEASE_MAX_DEFERRAL_MS
      expect(wakeTimes).toEqual([expiry])
      expect(db.claimDueWorkerTerminalAutoReleases(expiry - 1, () => true)).toBe(0)
      expect(db.claimDueWorkerTerminalAutoReleases(expiry, () => true)).toBe(1)
      expect(db.getWorkerTerminalResource(resource.id)?.release_state).toBe('requested')
    } finally {
      clock.mockRestore()
      db.close()
    }
  })
})
