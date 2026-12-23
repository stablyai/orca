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

  // Automatic moves are on in the fake ports, so a lost decline would show as a preview.
  it("keeps Don't ask again through a host Remove, release and later Add", async () => {
    const orchestrator = start()
    await orchestrator.userAction('Ubuntu', 'decline')
    await orchestrator.releasedByUser('Ubuntu', 'removed')
    await orchestrator.releasedByUser('Ubuntu', 'released-here')
    orchestrator.hostAddedByUser('Ubuntu')
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({
      reason: 'declined',
      cause: 'not-asked'
    })
    expect(ports.preview).not.toHaveBeenCalled()
    // A release without the user's earlier "Don't ask again" is still taken back by an Add.
    await orchestrator.releasedByUser('Debian', 'released-here')
    orchestrator.hostAddedByUser('Debian')
    expect(stateOf(orchestrator, 'Debian')).toEqual({ kind: 'pending' })
  })

  it("keeps Don't ask again through a Remove left pending, then a Connect", async () => {
    const orchestrator = start()
    await orchestrator.userAction('Ubuntu', 'decline')
    vi.mocked(ports.hostRemovalPending).mockReturnValue(true)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ reason: 'removal-pending' })
    vi.mocked(ports.hostRemovalPending).mockReturnValue(false)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({
      reason: 'declined',
      cause: 'not-asked'
    })
    expect(ports.preview).not.toHaveBeenCalled()
  })

  it("a project-opened wake never moves a distro the user said Don't ask again for", async () => {
    const orchestrator = start()
    await orchestrator.userAction('Ubuntu', 'decline')
    await orchestrator.trigger('Ubuntu', 'project-opened')
    expect(ports.preview).not.toHaveBeenCalled()
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ reason: 'declined' })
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

  it('keeps a decline made while the step awaits whether the host was kept', async () => {
    const orchestrator = start()
    vi.mocked(ports.hostRemovalPending).mockReturnValue(true)
    await orchestrator.trigger('Ubuntu', 'connect')
    vi.mocked(ports.hostRemovalPending).mockReturnValue(false)
    let settle: (kept: boolean) => void = () => {}
    vi.mocked(ports.hasHost).mockImplementation(
      () => new Promise<boolean>((resolve) => (settle = resolve))
    )
    const step = orchestrator.trigger('Ubuntu', 'connect')
    await vi.waitFor(() => expect(ports.hasHost).toHaveBeenCalled())
    await orchestrator.userAction('Ubuntu', 'decline')
    settle(true)
    await step
    expect(ports.preview).not.toHaveBeenCalled()
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({
      reason: 'declined',
      cause: 'not-asked'
    })
  })

  it("keeps Don't ask again when Not now comes after it", async () => {
    const orchestrator = start()
    await orchestrator.userAction('Ubuntu', 'decline')
    await orchestrator.userAction('Ubuntu', 'not-now')
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({
      reason: 'declined',
      cause: 'not-asked'
    })
  })

  it('reports the saved choices unloaded until an unreadable sidecar is read', async () => {
    let readable = false
    ports = fakePorts({
      load: () => (readable ? { kind: 'missing' } : { kind: 'unreadable' })
    })
    const orchestrator = new WslMoveOrchestrator(ports)
    running.push(orchestrator)
    expect(orchestrator.choicesLoaded).toBe(false)
    readable = true
    await orchestrator.userAction('Ubuntu', 'not-now')
    expect(orchestrator.choicesLoaded).toBe(true)
    expect(vi.mocked(ports.publish).mock.lastCall?.[1]).toBe(true)
  })
})
