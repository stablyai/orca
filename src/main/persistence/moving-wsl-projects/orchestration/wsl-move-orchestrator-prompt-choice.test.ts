import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, ready, stateOf, type Fake } from './wsl-move-orchestrator.test-support'
import { createWslMoveOrchestratorStore } from './wsl-move-orchestrator-store'
import { WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS } from './wsl-move-orchestrator-transitions'

describe("the bridge move prompt's Not now and Don't ask again", () => {
  let userDataPath: string
  let ports: Fake
  const running: WslMoveOrchestrator[] = []
  const start = (): WslMoveOrchestrator => {
    const store = createWslMoveOrchestratorStore(userDataPath, () => 42)
    ports = fakePorts({ load: store.load, save: store.save })
    const orchestrator = new WslMoveOrchestrator(ports)
    running.push(orchestrator)
    return orchestrator
  }

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-prompt-choice-'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    for (const orchestrator of running.splice(0)) {
      await orchestrator.whenIdle()
      orchestrator.dispose()
    }
    vi.restoreAllMocks()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('records each choice for its own distro, across a restart, without moving anything', async () => {
    const first = start()
    await first.userAction('Ubuntu', 'decline')
    await first.userAction('Debian', 'not-now')
    await first.whenIdle()
    // Recording a choice never previews or starts a move.
    expect(ports.preview).not.toHaveBeenCalled()
    expect(ports.start).not.toHaveBeenCalled()
    expect(stateOf(first, 'Ubuntu')).toEqual({
      kind: 'parked',
      reason: 'declined',
      cause: 'not-asked'
    })
    expect(stateOf(first, 'Debian')).toEqual({
      kind: 'parked',
      reason: 'not-now',
      until: ports.now() + WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS
    })
    // A third distro the user answered nothing for has no state against it.
    expect(stateOf(first, 'Alpine')).toBeUndefined()
    first.dispose()

    const second = start()
    await second.whenIdle()
    expect(stateOf(second, 'Ubuntu')).toMatchObject({ reason: 'declined', cause: 'not-asked' })
    expect(stateOf(second, 'Debian')).toMatchObject({ reason: 'not-now' })
  })

  it('records a choice made while a step for the distro runs, and that step stands down', async () => {
    const orchestrator = start()
    let answer: (preview: Awaited<ReturnType<Fake['preview']>>) => void = () => {}
    vi.mocked(ports.preview).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const step = orchestrator.trigger('Ubuntu', 'connect')
    await vi.waitFor(() => expect(ports.preview).toHaveBeenCalled())
    const reply = await orchestrator.userAction('Ubuntu', 'decline')
    answer(ready('Ubuntu'))
    await step
    expect(reply.record.state).toMatchObject({ reason: 'declined', cause: 'not-asked' })
    expect(ports.start).not.toHaveBeenCalled()
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ cause: 'not-asked' })
  })

  it.each([
    ['runs a Retry the user chose during it', undefined, ['Ubuntu']],
    ['drops that Retry again after a later Not now', 'not-now' as const, []]
  ])('an automatic readiness check %s', async (_name, later, moves) => {
    const orchestrator = start()
    let answer: (readiness: 'not-running') => void = () => {}
    vi.mocked(ports.isHostReady).mockReturnValue(false)
    vi.mocked(ports.prepareHost).mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve('not-running')))
    )
    const step = orchestrator.trigger('Ubuntu', 'connect')
    await vi.waitFor(() => expect(ports.prepareHost).toHaveBeenCalled())
    await orchestrator.userAction('Ubuntu', 'retry')
    if (later) {
      await orchestrator.userAction('Ubuntu', later)
    }
    answer('not-running')
    await step
    await orchestrator.whenIdle()
    expect(ports.userActs).toEqual(moves)
    expect(vi.mocked(ports.start).mock.calls.map(([distro]) => distro)).toEqual(moves)
  })

  describe('Move to a replaced distro during an automatic check', () => {
    const duringCheck = async (act: (orchestrator: WslMoveOrchestrator) => Promise<unknown>) => {
      const orchestrator = start()
      ports.finishedMove = () => ({ migrationId: 'm0', distroGuid: 'old' })
      vi.mocked(ports.checkMovedDistro).mockResolvedValue('replaced')
      await orchestrator.trigger('Ubuntu', 'connect')
      expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
      let answer: () => void = () => {}
      vi.mocked(ports.checkMovedDistro).mockImplementationOnce(
        () => new Promise((resolve) => (answer = () => resolve('replaced')))
      )
      const step = orchestrator.trigger('Ubuntu', 'connect')
      await vi.waitFor(() => expect(ports.checkMovedDistro).toHaveBeenCalledTimes(2))
      await act(orchestrator)
      answer()
      await step
      await orchestrator.whenIdle()
      return orchestrator
    }
    const retry = (orchestrator: WslMoveOrchestrator) => orchestrator.userAction('Ubuntu', 'retry')
    const moveToHost = (orchestrator: WslMoveOrchestrator) =>
      orchestrator.userAction('Ubuntu', 'move-to-new-host')

    it('releases the old moves first, once, also after a second click or an opened project', async () => {
      await duringCheck(async (orchestrator) => {
        await moveToHost(orchestrator)
        await moveToHost(orchestrator)
        await orchestrator.trigger('Ubuntu', 'project-opened')
      })
      expect(ports.releaseForNewHost).toHaveBeenCalledTimes(1)
    })

    it('only offers it again after a Retry', async () => {
      const orchestrator = await duringCheck(retry)
      expect(ports.releaseForNewHost).not.toHaveBeenCalled()
      expect(ports.start).not.toHaveBeenCalled()
      expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    })

    it('does nothing once the user removed the host, and a later Retry only offers it again', async () => {
      const orchestrator = await duringCheck(async (running) => {
        await moveToHost(running)
        await running.releasedByUser('Ubuntu', 'removed')
      })
      await retry(orchestrator)
      await orchestrator.whenIdle()
      expect(ports.releaseForNewHost).not.toHaveBeenCalled()
      expect(ports.start).not.toHaveBeenCalled()
      expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    })
  })

  it('tells a waiting preview that Not now came, so it starts no host', async () => {
    const orchestrator = start()
    let answer: (preview: Awaited<ReturnType<Fake['preview']>>) => void = () => {}
    vi.mocked(ports.preview).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const step = orchestrator.userAction('Ubuntu', 'retry')
    await vi.waitFor(() => expect(ports.preview).toHaveBeenCalled())
    const stillWanted = vi.mocked(ports.preview).mock.calls[0]?.[3]
    expect(stillWanted?.()).toBe(true)
    await orchestrator.userAction('Ubuntu', 'not-now')
    expect(stillWanted?.()).toBe(false)
    answer(ready('Ubuntu'))
    await step
  })

  it('keeps a decline made while the step awaits the host Remove check', async () => {
    const orchestrator = start()
    let settle: (pending: boolean) => void = () => {}
    vi.mocked(ports.hostRemovalPending).mockImplementation(
      () => new Promise<boolean>((resolve) => (settle = resolve))
    )
    const step = orchestrator.trigger('Ubuntu', 'connect')
    await vi.waitFor(() => expect(ports.hostRemovalPending).toHaveBeenCalled())
    await orchestrator.userAction('Ubuntu', 'decline')
    // A pending Remove would park the stale record over the decline, losing its cause.
    settle(true)
    await step
    expect(ports.preview).not.toHaveBeenCalled()
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({
      reason: 'declined',
      cause: 'not-asked'
    })
  })
})
