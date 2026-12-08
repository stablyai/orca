import { afterEach, describe, expect, it, vi } from 'vitest'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { blocker, fakePorts, ready, stateOf } from './wsl-move-orchestrator.test-support'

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
  it("keeps the user's Retry as theirs when a later wake resumes it, and only until it ends", async () => {
    const ports = fakePorts()
    vi.mocked(ports.preview).mockResolvedValueOnce(ready('Ubuntu', [blocker]))
    const orchestrator = new WslMoveOrchestrator(ports)
    running.push(orchestrator)
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('deferred')
    expect(ports.start).not.toHaveBeenCalled()

    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.whenIdle()
    expect(vi.mocked(ports.start).mock.calls.map((call) => call[3])).toEqual(['user'])
    // The move ended, so the ask is settled: nothing of it outlives the move on the record.
    expect(orchestrator.list().find((r) => r.distro === 'Ubuntu')?.userAsked).toBeUndefined()
  })
})
