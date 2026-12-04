import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostedWorker, type HostedWorkerSupervisor } from './hosted-worker'
import type {
  UtilityWorkerPort,
  UtilityWorkerPortEvent,
  UtilityWorkerPortRequest
} from './utility-worker-host-protocol'

class FakeUtilityPort extends EventEmitter implements UtilityWorkerPort<UtilityWorkerPortEvent> {
  readonly sent: UtilityWorkerPortRequest[] = []
  closed = false

  postMessage(message: unknown): void {
    this.sent.push(message as UtilityWorkerPortRequest)
  }

  start(): void {}

  close(): void {
    this.closed = true
  }
}

function makeSupervisor(overrides: Partial<HostedWorkerSupervisor> = {}): HostedWorkerSupervisor {
  return {
    startFailed: vi.fn(),
    portLost: vi.fn(),
    outOfMemory: vi.fn(),
    exited: vi.fn(),
    ack: vi.fn(),
    ...overrides
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('HostedWorker terminate timeout escalation', () => {
  it('escalates to terminateTimedOut without settling terminate until OS exit proof arrives', async () => {
    vi.useFakeTimers()
    const port = new FakeUtilityPort()
    const terminateTimedOut = vi.fn()
    const worker = new HostedWorker(
      1,
      { filename: '/tmp/worker.js', name: 'orca-port-scan', terminateTimeoutMs: 10_000 },
      port,
      'Orca Port Scan Host',
      makeSupervisor({ terminateTimedOut })
    )

    let settled = false
    const terminated = worker.terminate().then((code) => {
      settled = true
      return code
    })

    expect(port.sent).toEqual([{ type: 'terminate' }])
    await vi.advanceTimersByTimeAsync(9_999)
    expect(terminateTimedOut).not.toHaveBeenCalled()
    expect(settled).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    expect(terminateTimedOut).toHaveBeenCalledTimes(1)
    // Timeout only escalates to process kill; terminate() stays pending until actual exit proof.
    expect(settled).toBe(false)

    const exits: number[] = []
    worker.on('exit', (code: number) => exits.push(code))
    port.emit('close')

    await expect(terminated).resolves.toBe(1)
    expect(exits).toEqual([1])
  })

  it('clears the escalation timer when the worker exits before terminateTimeoutMs', async () => {
    vi.useFakeTimers()
    const port = new FakeUtilityPort()
    const terminateTimedOut = vi.fn()
    const worker = new HostedWorker(
      1,
      { filename: '/tmp/worker.js', name: 'orca-port-scan', terminateTimeoutMs: 10_000 },
      port,
      'Orca Port Scan Host',
      makeSupervisor({ terminateTimedOut })
    )

    const terminated = worker.terminate()
    port.emit('message', { data: { type: 'exit', code: 0 } })
    await expect(terminated).resolves.toBe(0)

    await vi.advanceTimersByTimeAsync(20_000)
    expect(terminateTimedOut).not.toHaveBeenCalled()
  })
})
