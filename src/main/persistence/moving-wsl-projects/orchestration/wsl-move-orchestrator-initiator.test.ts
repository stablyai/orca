import { afterEach, describe, expect, it, vi } from 'vitest'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts } from './wsl-move-orchestrator.test-support'

describe("the orchestrator's move initiator", () => {
  const running: WslMoveOrchestrator[] = []
  afterEach(async () => {
    for (const orchestrator of running.splice(0)) {
      await orchestrator.whenIdle()
      orchestrator.dispose()
    }
  })

  // Telemetry gates automatic moves on this: a wake's move must never read as the user's.
  it("starts a wake's move as auto and the user's Retry as user", async () => {
    const ports = fakePorts()
    const orchestrator = new WslMoveOrchestrator(ports)
    running.push(orchestrator)
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.userAction('Debian', 'retry')
    await orchestrator.whenIdle()
    const calls = vi.mocked(ports.start).mock.calls
    expect(new Map(calls.map(([distro, , , initiator]) => [distro, initiator]))).toEqual(
      new Map([
        ['Ubuntu', 'auto'],
        ['Debian', 'user']
      ])
    )
  })
})
