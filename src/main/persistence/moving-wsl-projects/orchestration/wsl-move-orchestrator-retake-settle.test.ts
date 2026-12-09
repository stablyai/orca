import { afterEach, describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, moved, stateOf, type Fake } from './wsl-move-orchestrator.test-support'
import { WSL_MOVE_USER_ASK_LAPSE_MS } from './wsl-move-orchestrator-retake'

const DAY = 24 * 60 * 60_000

/** A re-take after the user's Move to a replaced distro's host, one project left named. */
function retaking(changes: Partial<WslMoveOrchestratorRecord> = {}): WslMoveOrchestratorRecord {
  return {
    distro: 'Ubuntu',
    state: { kind: 'pending' },
    attempts: 0,
    appVersion: '1.0.0',
    updatedAt: 0,
    answer: null,
    userAsked: true,
    userAskedAt: 1_000,
    retakeAutomations: ['auto-1'],
    newDistroProjects: {
      projects: [
        { kind: 'repo', id: 'gone', name: 'gone', path: '/home/dev/gone', folder: 'missing' },
        { kind: 'repo', id: 'here', name: 'here', path: '/home/dev/here', folder: 'present' }
      ]
    },
    ...changes
  }
}

describe('a re-take as the record carries it', () => {
  const running: WslMoveOrchestrator[] = []
  const open = (record: WslMoveOrchestratorRecord, overrides: Partial<Fake> = {}) => {
    const ports = fakePorts({
      autoMovesBridgeProjects: () => false,
      load: () => ({
        kind: 'readable',
        records: new Map([[wslMoveJournalKey(record.distro), record]]),
        unknownKeys: new Set()
      }),
      ...overrides
    })
    const orchestrator = new WslMoveOrchestrator(ports)
    running.push(orchestrator)
    return { ports, orchestrator }
  }
  afterEach(async () => {
    for (const orchestrator of running.splice(0)) {
      await orchestrator.whenIdle()
      orchestrator.dispose()
    }
    vi.restoreAllMocks()
  })

  /** The start port, with the user's click landing in the window wait or mid-move. */
  function clickDuring(when: 'window-wait' | 'move', click: () => Promise<unknown>) {
    return vi.fn(async (_d, stillWanted: () => boolean, _f, _i, prepare?: () => Promise<void>) => {
      if (when === 'window-wait') {
        await click()
      }
      if (!stillWanted()) {
        return { outcome: 'refused' as const, code: 'wsl_move_cancelled' as const }
      }
      await prepare?.()
      if (when === 'move') {
        await click()
      }
      return moved
    })
  }

  it.each([
    ['remove-not-found', 'window-wait'],
    ['remove-not-found', 'move'],
    ['added-on-host', 'window-wait'],
    ['added-on-host', 'move']
  ] as const)('a %s click during the %s still settles the move', async (action, when) => {
    const { ports, orchestrator } = open(retaking())
    const keys = action === 'added-on-host' ? ['repo:here'] : []
    ports.start = clickDuring(when, () => orchestrator.userAction('Ubuntu', action, keys))
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.whenIdle()
    const record = orchestrator.list()[0]
    expect(record?.state).toEqual({ kind: 'done', migrationId: 'm1' })
    expect(record?.userAsked).toBeUndefined()
    expect(record?.retakeAutomations).toBeUndefined()
    expect(ports.turnOnRetakeAutomations).toHaveBeenCalledWith(['auto-1'])
    // The click's mark is kept on the settled record.
    const [gone, here] = record?.newDistroProjects?.projects ?? []
    expect(action === 'remove-not-found' ? gone?.removed : here?.added).toBe(true)
    ports.start = vi.fn(async () => moved)
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(ports.start).toHaveBeenCalledTimes(1)
  })

  it('never leaves a move running when its step throws', async () => {
    const { ports, orchestrator } = open(retaking())
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    ports.track = vi.fn((_trigger, record) => {
      if (record.state.kind === 'moving') {
        throw new Error('telemetry down')
      }
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.whenIdle()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('pending')
  })

  it('saves the settled move even when its telemetry throws', async () => {
    const { ports, orchestrator } = open(retaking())
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    ports.track = vi.fn((_trigger, record) => {
      if (record.state.kind === 'done') {
        throw new Error('telemetry down')
      }
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.whenIdle()
    expect(ports.saved.get(wslMoveJournalKey('Ubuntu'))?.state.kind).toBe('done')
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('done')
  })

  it('keeps a Remove made during the startup registry check', async () => {
    let orchestrator: WslMoveOrchestrator | undefined
    const opened = open(
      retaking({
        state: { kind: 'done', migrationId: 'm0' },
        userAsked: undefined,
        userAskedAt: undefined,
        retakeAutomations: undefined
      }),
      {
        movedDistros: () => ['Ubuntu'],
        finishedMove: () => ({ migrationId: 'm0', distroGuid: 'old' }),
        checkMovedDistro: vi.fn(async () => {
          await orchestrator?.userAction('Ubuntu', 'remove-not-found')
          return 'replaced' as const
        })
      }
    )
    orchestrator = opened.orchestrator
    await orchestrator.recheckMovedDistros()
    const record = orchestrator.list()[0]
    expect(record?.state.kind).toBe('distro-replaced')
    expect(record?.newDistroProjects?.projects[0]?.removed).toBe(true)
  })

  it('drops the ask and turns held automations on for a loaded record no longer waiting', async () => {
    const { ports, orchestrator } = open(
      retaking({ state: { kind: 'done', migrationId: 'm0' }, newDistroProjects: undefined })
    )
    expect(orchestrator.list()[0]?.userAsked).toBeUndefined()
    expect(ports.turnOnRetakeAutomations).toHaveBeenCalledWith(['auto-1'])
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.preview).not.toHaveBeenCalled()
    expect(ports.start).not.toHaveBeenCalled()
  })

  it.each(['backoff', 'deferred', 'waiting-for-host'] as const)(
    'forgets the ask when the distro turns out replaced while %s',
    async (kind) => {
      const state =
        kind === 'backoff'
          ? { kind, nextAttemptAt: 0, reason: 'wsl_move_window_unavailable' }
          : kind === 'deferred'
            ? { kind, blockers: [], rechecks: 0 }
            : { kind, migrationId: 'm0' }
      const { ports, orchestrator } = open(retaking({ state }), {
        finishedMove: () => ({ migrationId: 'm0', distroGuid: 'old' }),
        checkMovedDistro: vi.fn(async () => 'replaced' as const)
      })
      await orchestrator.trigger('Ubuntu', 'connect')
      expect(orchestrator.list()[0]).toMatchObject({ state: { kind: 'distro-replaced' } })
      expect(orchestrator.list()[0]?.userAsked).toBeUndefined()
      expect(orchestrator.list()[0]?.retakeAutomations).toBeUndefined()
      expect(ports.turnOnRetakeAutomations).toHaveBeenCalledWith(['auto-1'])
      expect(ports.start).not.toHaveBeenCalled()
    }
  )

  it('settles a week-old ask left in backoff, turning its automations back on', async () => {
    const backoff = {
      kind: 'backoff' as const,
      nextAttemptAt: 0,
      reason: 'wsl_move_window_unavailable'
    }
    const { ports, orchestrator } = open(retaking({ state: backoff }))
    ports.clock.now = 1_000 + WSL_MOVE_USER_ASK_LAPSE_MS + DAY
    for (const wake of ['connect', 'timer', 'project-opened', 'connect'] as const) {
      await orchestrator.trigger('Ubuntu', wake)
      await orchestrator.whenIdle()
    }
    expect(ports.start).not.toHaveBeenCalled()
    expect(ports.turnOnRetakeAutomations).toHaveBeenCalledWith(['auto-1'])
    expect(orchestrator.list()[0]).toMatchObject({ state: { kind: 'pending' }, answer: null })
    expect(orchestrator.list()[0]?.userAsked).toBeUndefined()
    expect(orchestrator.list()[0]?.retakeAutomations).toBeUndefined()
  })

  it('lets a week-old ask lapse, and resumes a newer quit-interrupted one', async () => {
    const stale = open(retaking({ state: { kind: 'moving' } }))
    stale.ports.clock.now = 1_000 + WSL_MOVE_USER_ASK_LAPSE_MS
    await stale.orchestrator.trigger('Ubuntu', 'connect')
    expect(stale.ports.start).not.toHaveBeenCalled()
    expect(stale.orchestrator.list()[0]?.userAsked).toBeUndefined()
    expect(stale.ports.turnOnRetakeAutomations).toHaveBeenCalledWith(['auto-1'])

    const fresh = open(retaking({ state: { kind: 'moving' } }))
    fresh.ports.clock.now = 1_000 + 6 * DAY
    await fresh.orchestrator.trigger('Ubuntu', 'connect')
    expect(fresh.ports.start).toHaveBeenCalledTimes(1)
    expect(stateOf(fresh.orchestrator, 'Ubuntu')?.kind).toBe('done')
  })

  it('turns every held automation on when the re-take starts, moved or not', async () => {
    const { ports, orchestrator } = open(
      retaking({
        retakeAutomations: ['auto-1', 'auto-2']
      })
    )
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.whenIdle()
    // auto-2's project left the plan: it stays a local row, and ran here before the move.
    expect(ports.turnOnRetakeAutomations).toHaveBeenCalledTimes(1)
    expect(ports.turnOnRetakeAutomations).toHaveBeenCalledWith(['auto-1', 'auto-2'])
    expect(orchestrator.list()[0]?.retakeAutomations).toBeUndefined()
  })

  it('turns automations back on when the user parks a waiting re-take', async () => {
    const { ports, orchestrator } = open(retaking())
    await orchestrator.userAction('Ubuntu', 'not-now')
    expect(orchestrator.list()[0]?.retakeAutomations).toBeUndefined()
    expect(ports.turnOnRetakeAutomations).toHaveBeenCalledWith(['auto-1'])
  })

  it('turns a release’s automations back on when the user chose otherwise during it', async () => {
    let orchestrator: WslMoveOrchestrator | undefined
    const opened = open(retaking({ state: { kind: 'distro-replaced' }, userAsked: undefined }), {
      finishedMove: () => ({ migrationId: 'm0', distroGuid: 'old' }),
      releaseForNewHost: vi.fn(async () => {
        await orchestrator?.userAction('Ubuntu', 'decline')
        return {
          kind: 'released' as const,
          distroGuid: 'new-guid',
          remaining: null,
          left: [],
          automations: ['auto-9']
        }
      })
    })
    orchestrator = opened.orchestrator
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(opened.ports.start).not.toHaveBeenCalled()
    expect(opened.ports.turnOnRetakeAutomations).toHaveBeenCalledWith(['auto-9'])
  })
})
