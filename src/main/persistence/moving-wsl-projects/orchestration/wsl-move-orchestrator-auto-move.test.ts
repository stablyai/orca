import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
})
