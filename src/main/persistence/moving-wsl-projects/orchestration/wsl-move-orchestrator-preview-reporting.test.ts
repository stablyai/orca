import { afterEach, expect, it, vi } from 'vitest'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts } from './wsl-move-orchestrator.test-support'

const running: WslMoveOrchestrator[] = []
afterEach(async () => {
  for (const orchestrator of running.splice(0)) {
    await orchestrator.whenIdle()
    orchestrator.dispose()
  }
  vi.restoreAllMocks()
})

// Telemetry gates automatic moves on this: a wake's preview must never read as the user's.
it("previews a wake's move as auto and the user's Retry as user", async () => {
  const ports = fakePorts()
  const orchestrator = new WslMoveOrchestrator(ports)
  running.push(orchestrator)
  await orchestrator.trigger('Ubuntu', 'connect')
  await orchestrator.userAction('Debian', 'retry')
  await orchestrator.whenIdle()
  const previews = vi.mocked(ports.preview).mock.calls
  expect(new Map(previews.map(([distro, , initiator]) => [distro, initiator]))).toEqual(
    new Map([
      ['Ubuntu', 'auto'],
      ['Debian', 'user']
    ])
  )
})

it('reports the code of an error a preview threw', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const ports = fakePorts({ presence: () => 'away' })
  const orchestrator = new WslMoveOrchestrator(ports)
  running.push(orchestrator)
  vi.mocked(ports.preview).mockRejectedValue(
    Object.assign(new Error('could not read it'), { code: 'EBUSY' })
  )
  await orchestrator.trigger('Ubuntu', 'connect')
  expect(ports.track).toHaveBeenCalledWith(
    'connect',
    expect.objectContaining({ state: expect.objectContaining({ kind: 'backoff' }) }),
    expect.objectContaining({ outcome: 'reset', errorCode: 'EBUSY' })
  )
})
