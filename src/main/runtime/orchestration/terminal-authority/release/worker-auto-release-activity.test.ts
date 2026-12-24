import { describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { WorkerAutoReleaseActivity } from './worker-auto-release-activity'
import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import type { AgentPhase } from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../structured-sessions/structured-worker-identity'

function moved(paneKey: string, from: AgentPhase, to: AgentPhase): AgentPaneChange {
  return {
    kind: 'moved',
    paneKey,
    workspace: { worktreeId: 'wt-1', sshHostId: null },
    from,
    to,
    at: 1_000,
    transition: null
  }
}

function seedOwnedWorkerResource(
  db: OrchestrationDb,
  params: {
    dispatchId: string
    paneKey: string
    terminalHandle: string
    processIncarnation?: string
    hostScope?: string
  }
) {
  return db.createWorkerTerminalResourceStatement({
    dispatchId: params.dispatchId,
    worktreeId: 'wt-1',
    terminalHandle: params.terminalHandle,
    paneKey: params.paneKey,
    processIncarnation: params.processIncarnation ?? `pty-${params.dispatchId}:inc-1`,
    hostScope: params.hostScope ?? JSON.stringify({ kind: 'local', hostId: 'local' }),
    ownership: 'owned'
  })
}

describe('WorkerAutoReleaseActivity', () => {
  it('suspends and restarts armed terminal workers while refreshing cache on arm, rekey, and raw SQL updates', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const activity = new WorkerAutoReleaseActivity(() => db)
      const paneA = 'tab-a:11111111-1111-4111-8111-111111111111'
      const paneB = 'tab-b:22222222-2222-4222-8222-222222222222'
      const paneC = 'tab-c:33333333-3333-4333-8333-333333333333'

      // Prime the empty armed-pane cache before any worker is armed.
      expect(db.hasAnyArmedWorkerTerminalAutoRelease()).toBe(false)
      expect(db.hasArmedWorkerTerminalAutoReleaseForPane(paneA)).toBe(false)
      activity.observePane(moved(paneA, 'done', 'working'))

      const resource = seedOwnedWorkerResource(db, {
        dispatchId: 'ctx-1',
        paneKey: paneA,
        terminalHandle: 'term-1'
      })
      db.armWorkerTerminalAutoReleaseStatement('ctx-1', 1_000_000)

      expect(db.hasAnyArmedWorkerTerminalAutoRelease()).toBe(true)
      expect(db.hasArmedWorkerTerminalAutoReleaseForPane(paneA)).toBe(true)
      expect(db.hasArmedWorkerTerminalAutoReleaseForPane(paneB)).toBe(false)
      expect(db.getWorkerTerminalResource(resource.id)?.auto_release_at).not.toBeNull()

      // Entering a turn suspends the countdown; finishing restarts it.
      activity.observePane(moved(paneA, 'done', 'working'))
      expect(db.getWorkerTerminalResource(resource.id)?.auto_release_at).toBeNull()
      activity.observePane(moved(paneA, 'working', 'done'))
      expect(db.getWorkerTerminalResource(resource.id)?.auto_release_at).not.toBeNull()

      // Rekeying invalidates the cache so the new pane key controls the countdown.
      db.rekeyWorkerTerminalResourcePaneKey({ fromPaneKey: paneA, toPaneKey: paneB })
      expect(db.hasArmedWorkerTerminalAutoReleaseForPane(paneA)).toBe(false)
      expect(db.hasArmedWorkerTerminalAutoReleaseForPane(paneB)).toBe(true)
      activity.observePane(moved(paneB, 'done', 'working'))
      expect(db.getWorkerTerminalResource(resource.id)?.auto_release_at).toBeNull()

      // Raw SQL updates also invalidate the cache through the TEMP resource trigger.
      db.db
        .prepare('UPDATE worker_terminal_resources SET pane_key = ? WHERE id = ?')
        .run(paneC, resource.id)
      expect(db.hasArmedWorkerTerminalAutoReleaseForPane(paneC)).toBe(true)
      activity.observePane(moved(paneC, 'working', 'done'))
      expect(db.getWorkerTerminalResource(resource.id)?.auto_release_at).not.toBeNull()
    } finally {
      db.close()
    }
  })

  it('suspends and restarts a countdown whose pane moved to a new tab without a rekey', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const activity = new WorkerAutoReleaseActivity(() => db)
      const leafId = '11111111-1111-4111-8111-111111111111'
      const movedPane = `tab-new:${leafId}`
      const resource = seedOwnedWorkerResource(db, {
        dispatchId: 'ctx-moved-1',
        paneKey: `tab-old:${leafId}`,
        terminalHandle: 'term-moved-1'
      })
      db.armWorkerTerminalAutoReleaseStatement('ctx-moved-1', 1_000_000)

      expect(
        db.hasArmedWorkerTerminalAutoReleaseForPane('tab-new:22222222-2222-4222-8222-222222222222')
      ).toBe(false)
      activity.observePane(moved(movedPane, 'done', 'working'))
      expect(db.getWorkerTerminalResource(resource.id)?.auto_release_at).toBeNull()
      activity.observePane(moved(movedPane, 'working', 'done'))
      expect(db.getWorkerTerminalResource(resource.id)?.auto_release_at).not.toBeNull()
    } finally {
      db.close()
    }
  })

  it('keeps repeated activity on the exact pane row when a stale same-leaf row also exists', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const activity = new WorkerAutoReleaseActivity(() => db)
      const leafId = '11111111-1111-4111-8111-111111111111'
      const pane = `tab-new:${leafId}`
      const exact = seedOwnedWorkerResource(db, {
        dispatchId: 'ctx-exact',
        paneKey: pane,
        terminalHandle: 'term-exact'
      })
      const stale = seedOwnedWorkerResource(db, {
        dispatchId: 'ctx-stale',
        paneKey: `tab-old:${leafId}`,
        terminalHandle: 'term-stale'
      })
      db.armWorkerTerminalAutoReleaseStatement('ctx-exact', 1_000_000)
      db.armWorkerTerminalAutoReleaseStatement('ctx-stale', 1_000_000)
      const staleDeadline = db.getWorkerTerminalResource(stale.id)?.auto_release_at

      activity.observePane(moved(pane, 'done', 'working'))
      activity.observePane(moved(pane, 'working', 'needs-you'))
      expect(db.getWorkerTerminalResource(exact.id)?.auto_release_at).toBeNull()
      expect(db.getWorkerTerminalResource(stale.id)?.auto_release_at).toBe(staleDeadline)

      activity.observePane(moved(pane, 'needs-you', 'done'))
      expect(db.getWorkerTerminalResource(exact.id)?.auto_release_at).not.toBeNull()
      expect(db.getWorkerTerminalResource(stale.id)?.auto_release_at).toBe(staleDeadline)
    } finally {
      db.close()
    }
  })

  it('keeps a chat deadline while busy and grants a full grace period on rest', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const activity = new WorkerAutoReleaseActivity(() => db)
      const sessionId = 'chat-worker-1'
      const paneKey = mintStructuredWorkerPaneKey(sessionId)

      // Prime empty cache with a non-worker chat first.
      activity.observeChat({ sessionId: 'other-chat', status: 'working' })
      expect(db.hasAnyArmedWorkerTerminalAutoRelease()).toBe(false)

      seedOwnedWorkerResource(db, {
        dispatchId: 'ctx-chat-1',
        paneKey,
        terminalHandle: mintStructuredWorkerHandle(),
        processIncarnation: structuredWorkerProcessIncarnation(sessionId)
      })
      db.armWorkerTerminalAutoReleaseStatement('ctx-chat-1', 1_000_000)
      activity.observeChat({ sessionId, status: 'working' })
      expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBe(1_120_000)

      const clock = vi.spyOn(Date, 'now').mockReturnValue(1_110_000)
      try {
        activity.observeChat({ sessionId, status: 'idle' })
        expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBe(1_230_000)
      } finally {
        clock.mockRestore()
      }
    } finally {
      db.close()
    }
  })

  it('does not retain stale armed-pane membership after a rolled-back transaction', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const paneA = 'tab-a:11111111-1111-4111-8111-111111111111'
      const paneB = 'tab-b:22222222-2222-4222-8222-222222222222'
      const resource = seedOwnedWorkerResource(db, {
        dispatchId: 'ctx-rollback-1',
        paneKey: paneA,
        terminalHandle: 'term-rollback-1'
      })
      db.armWorkerTerminalAutoReleaseStatement('ctx-rollback-1', 1_000_000)
      db.suspendWorkerTerminalAutoRelease(paneA)
      expect(db.getWorkerTerminalResource(resource.id)?.auto_release_at).toBeNull()

      // Mutate and read armed membership inside a transaction, then roll back.
      db.db.exec('BEGIN IMMEDIATE')
      db.rekeyWorkerTerminalResourcePaneKey({ fromPaneKey: paneA, toPaneKey: paneB })
      expect(db.hasArmedWorkerTerminalAutoReleaseForPane(paneB)).toBe(true)
      db.db.exec('ROLLBACK')

      // Pane A is still armed after rollback and must restart its countdown.
      expect(db.hasArmedWorkerTerminalAutoReleaseForPane(paneA)).toBe(true)
      expect(db.hasArmedWorkerTerminalAutoReleaseForPane(paneB)).toBe(false)
      db.restartWorkerTerminalAutoRelease(paneA, 2_000_000)
      expect(db.getWorkerTerminalResource(resource.id)?.auto_release_at).not.toBeNull()
    } finally {
      db.close()
    }
  })

  it('invalidates the armed-pane cache before synchronous worker status listeners run', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const paneA = 'tab-a:11111111-1111-4111-8111-111111111111'
      const paneB = 'tab-b:22222222-2222-4222-8222-222222222222'
      seedOwnedWorkerResource(db, {
        dispatchId: 'ctx-listener-1',
        paneKey: paneA,
        terminalHandle: 'term-listener-1'
      })
      // Prime the empty cache before arming.
      expect(db.hasAnyArmedWorkerTerminalAutoRelease()).toBe(false)

      const observedDuringNotice: { any: boolean; paneA: boolean; paneB: boolean }[] = []
      db.workerStatusListener = () => {
        observedDuringNotice.push({
          any: db.hasAnyArmedWorkerTerminalAutoRelease(),
          paneA: db.hasArmedWorkerTerminalAutoReleaseForPane(paneA),
          paneB: db.hasArmedWorkerTerminalAutoReleaseForPane(paneB)
        })
      }

      db.armWorkerTerminalAutoReleaseStatement('ctx-listener-1', 1_000_000)
      expect(observedDuringNotice.at(-1)).toEqual({ any: true, paneA: true, paneB: false })

      db.rekeyWorkerTerminalResourcePaneKey({ fromPaneKey: paneA, toPaneKey: paneB })
      expect(observedDuringNotice.at(-1)).toEqual({ any: true, paneA: false, paneB: true })
    } finally {
      db.close()
    }
  })
})
