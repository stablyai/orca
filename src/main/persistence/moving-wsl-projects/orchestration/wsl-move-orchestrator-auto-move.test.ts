import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWslMoveOrchestratorStore } from './wsl-move-orchestrator-store'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, stateOf, type Fake } from './wsl-move-orchestrator.test-support'
import { WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS } from './wsl-move-orchestrator-transitions'

const WAKES = ['connect', 'project-opened', 'startup'] as const

describe('Stage 2 automatic moves', () => {
  let ports: Fake
  let autoMove: boolean
  let orchestrator: WslMoveOrchestrator

  beforeEach(() => {
    autoMove = true
    ports = fakePorts({ autoMovesBridgeProjects: () => autoMove })
    orchestrator = new WslMoveOrchestrator(ports)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    await orchestrator.whenIdle()
    orchestrator.dispose()
    vi.restoreAllMocks()
  })

  it.each(WAKES)('moves an unanswered distro on a %s wake with the flag on', async (wake) => {
    await orchestrator.trigger('Ubuntu', wake)
    expect(ports.start).toHaveBeenCalledTimes(1)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({
      kind: 'done',
      migrationId: 'm1'
    })
  })

  it.each(WAKES)('touches nothing on a %s wake with the flag off', async (wake) => {
    autoMove = false
    await orchestrator.trigger('Ubuntu', wake)
    expect(ports.prepareHost).not.toHaveBeenCalled()
    expect(ports.preview).not.toHaveBeenCalled()
    expect(ports.start).not.toHaveBeenCalled()
  })

  it("still runs the user's own move with the flag off", async () => {
    autoMove = false
    await orchestrator.trigger('Ubuntu', 'user')
    expect(ports.start).toHaveBeenCalledTimes(1)
  })

  it.each(WAKES)(
    'asks again after a lapsed Not now instead of moving on a %s wake',
    async (wake) => {
      await orchestrator.userAction('Ubuntu', 'not-now')
      ports.clock.now += WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS + 1
      await orchestrator.trigger('Ubuntu', wake)
      expect(ports.preview).not.toHaveBeenCalled()
      expect(ports.start).not.toHaveBeenCalled()
      expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ kind: 'parked', reason: 'not-now' })
    }
  )

  it("never moves a distro the user said Don't ask again for, even after a new build", async () => {
    await orchestrator.userAction('Ubuntu', 'decline')
    ports.clock.now += WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS + 1
    // A new build is what lets other parked states try again.
    Object.assign(ports, { appVersion: '2.0.0' })
    for (const wake of WAKES) {
      await orchestrator.trigger('Ubuntu', wake)
    }
    expect(ports.preview).not.toHaveBeenCalled()
    expect(ports.start).not.toHaveBeenCalled()
  })

  const notNowUntil = (): number => ports.clock.now + WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS
  const expectNoMove = (): void => {
    expect(ports.preview).not.toHaveBeenCalled()
    expect(ports.start).not.toHaveBeenCalled()
  }

  it('keeps Not now through a Remove left pending and a later Connect', async () => {
    const until = notNowUntil()
    await orchestrator.userAction('Ubuntu', 'not-now')
    vi.mocked(ports.hostRemovalPending).mockReturnValue(true)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ reason: 'removal-pending' })
    vi.mocked(ports.hostRemovalPending).mockReturnValue(false)
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.trigger('Ubuntu', 'startup')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'parked', reason: 'not-now', until })
    expectNoMove()
  })

  it('never moves after Not now, a host Remove, then the host added again', async () => {
    await orchestrator.userAction('Ubuntu', 'not-now')
    await orchestrator.releasedByUser('Ubuntu', 'removed')
    orchestrator.hostAddedByUser('Ubuntu')
    ports.clock.now += WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS + 1
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ kind: 'parked', reason: 'not-now' })
    expectNoMove()
  })

  it.each([
    ['decline', { kind: 'parked', reason: 'declined', cause: 'not-asked' }],
    ['not-now', { kind: 'parked', reason: 'not-now' }]
  ] as const)(
    'keeps the answer %s across the distro going and coming back (R38)',
    async (action, kept) => {
      let verdict: 'gone' | 'present' = 'gone'
      ports.finishedMove = () => ({ migrationId: 'm0' })
      vi.mocked(ports.checkMovedDistro).mockImplementation(async () => verdict)
      await orchestrator.userAction('Ubuntu', action)
      await orchestrator.trigger('Ubuntu', 'connect')
      expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-gone' })
      verdict = 'present'
      await orchestrator.trigger('Ubuntu', 'connect')
      await orchestrator.trigger('Ubuntu', 'project-opened')
      expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject(kept)
      expectNoMove()
    }
  )

  it('keeps the answer in the sidecar across a restart', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-answer-'))
    try {
      const store = createWslMoveOrchestratorStore(userDataPath, () => 42)
      orchestrator.dispose()
      ports = fakePorts({ load: store.load, save: store.save })
      orchestrator = new WslMoveOrchestrator(ports)
      await orchestrator.userAction('Ubuntu', 'not-now')
      await orchestrator.releasedByUser('Ubuntu', 'removed')
      orchestrator.dispose()
      orchestrator = new WslMoveOrchestrator(ports)
      orchestrator.hostAddedByUser('Ubuntu')
      await orchestrator.trigger('Ubuntu', 'connect')
      expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ reason: 'not-now' })
      expectNoMove()
    } finally {
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })

  it("lets the user's own Retry take the answer back", async () => {
    await orchestrator.userAction('Ubuntu', 'not-now')
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(ports.start).toHaveBeenCalledTimes(1)
    expect(orchestrator.list()[0]?.answer).toBeNull()
  })

  // The Add dialog promises a move exactly here: a decline the Add takes back, with no answer.
  it.each(['removed', 'released-here'] as const)(
    'moves after a %s decline the user takes back with Add, when never answered',
    async (cause) => {
      await orchestrator.releasedByUser('Ubuntu', cause)
      orchestrator.hostAddedByUser('Ubuntu')
      await orchestrator.trigger('Ubuntu', 'connect')
      expect(ports.start).toHaveBeenCalledTimes(1)
    }
  )

  it.each(['decline', 'not-now'] as const)(
    'never auto-moves a %s distro the user Restored to pending',
    async (action) => {
      let verdict: 'replaced' | 'unknown' = 'replaced'
      ports.finishedMove = () => ({ migrationId: 'm0' })
      vi.mocked(ports.checkMovedDistro).mockImplementation(async () => verdict)
      await orchestrator.userAction('Ubuntu', action)
      await orchestrator.trigger('Ubuntu', 'connect')
      expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'restore-offered' })
      await orchestrator.userAction('Ubuntu', 'restore')
      expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'pending' })
      verdict = 'unknown'
      await orchestrator.trigger('Ubuntu', 'connect')
      expectNoMove()
    }
  )

  it("never turns Orca's own cancel into an answer", async () => {
    vi.mocked(ports.start).mockResolvedValueOnce({
      outcome: 'refused',
      code: 'wsl_move_cancelled'
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ kind: 'parked', reason: 'not-now' })
    expect(orchestrator.list()[0]?.answer).toBeNull()
    // Freed by a Remove the user takes back, the never-answered distro may move again.
    await orchestrator.releasedByUser('Ubuntu', 'removed')
    orchestrator.hostAddedByUser('Ubuntu')
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.start).toHaveBeenCalledTimes(2)
  })

  it('reads a Not now saved before the answer field as an answer, through Remove and re-Add', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-legacy-answer-'))
    try {
      const store = createWslMoveOrchestratorStore(userDataPath, () => 42)
      // As an older build wrote it: a not-now park and no `answer` key.
      const legacy = new Map([
        [
          'ubuntu',
          {
            distro: 'Ubuntu',
            state: {
              kind: 'parked' as const,
              reason: 'not-now' as const,
              until: ports.clock.now + 1
            },
            attempts: 0,
            appVersion: '1.0.0',
            updatedAt: 0
          }
        ]
      ])
      store.save(legacy)
      orchestrator.dispose()
      ports = fakePorts({ load: store.load, save: store.save })
      orchestrator = new WslMoveOrchestrator(ports)
      await orchestrator.releasedByUser('Ubuntu', 'removed')
      orchestrator.hostAddedByUser('Ubuntu')
      ports.clock.now += WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS
      await orchestrator.trigger('Ubuntu', 'connect')
      expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ reason: 'not-now' })
      expectNoMove()
    } finally {
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })
})
