import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, stateOf, type Fake } from './wsl-move-orchestrator.test-support'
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

  it("keeps Don't ask again when the user adds the distro's host, unlike a release", async () => {
    const orchestrator = start()
    await orchestrator.userAction('Ubuntu', 'decline')
    await orchestrator.releasedByUser('Debian', 'released-here')
    orchestrator.hostAddedByUser('Ubuntu')
    orchestrator.hostAddedByUser('Debian')
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ reason: 'declined' })
    expect(stateOf(orchestrator, 'Debian')).toEqual({ kind: 'pending' })
  })

  it("a project-opened wake never moves a distro the user said Don't ask again for", async () => {
    const orchestrator = start()
    await orchestrator.userAction('Ubuntu', 'decline')
    await orchestrator.trigger('Ubuntu', 'project-opened')
    expect(ports.preview).not.toHaveBeenCalled()
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ reason: 'declined' })
  })
})
