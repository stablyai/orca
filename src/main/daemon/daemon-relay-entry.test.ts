import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const startDeadline = vi.fn()
const cancelDeadline = vi.fn()
const createDaemonShutdownDeadline = vi.fn((..._args: unknown[]) => ({
  start: startDeadline,
  cancel: cancelDeadline
}))
const logEntries: { event: string; details?: Record<string, unknown> }[] = []
const closeLog = vi.fn()
const serverShutdown = vi.fn(async () => {})
const serverStart = vi.fn(async () => {})
let capturedServerOptions: Record<string, unknown> | null = null

vi.mock('../memory/host-malloc-tunables-claim', () => ({}))
vi.mock('../ipc/pty/host-env/inherited-orca-identity-claim', () => ({}))
vi.mock('../cli/appimage/appimage-generation-lease', () => ({
  leaseAppImageGenerationForCurrentProcess: vi.fn()
}))
vi.mock('./daemon-process-name', () => ({ setDaemonProcessName: vi.fn() }))
vi.mock('./endpoint/identity/daemon-ready-identity', () => ({
  readCurrentDaemonReadyIdentity: vi.fn(async () => ({ pid: process.pid, startedAtMs: 1 })),
  reportDaemonReady: vi.fn()
}))
vi.mock('./observability/daemon-file-log', () => ({
  createDaemonFileLog: vi.fn(() => ({
    log: (event: string, details?: Record<string, unknown>) => logEntries.push({ event, details }),
    close: closeLog
  })),
  createNoopDaemonFileLog: vi.fn(() => ({
    log: (event: string, details?: Record<string, unknown>) => logEntries.push({ event, details }),
    close: closeLog
  }))
}))
vi.mock('./process-scopes/daemon-cgroup-scope', () => ({
  detectOwnCgroupScopeUnit: vi.fn(() => null),
  ownFreshDaemonScope: vi.fn(() => null)
}))
vi.mock('./process-scopes/daemon-scope-death-watch', () => ({
  startDaemonScopeDeathWatch: vi.fn()
}))
vi.mock('./launch/daemon-shutdown-deadline', () => ({
  createDaemonShutdownDeadline: (...args: unknown[]) => createDaemonShutdownDeadline(...args)
}))
vi.mock('./server/daemon-relay-server', () => ({
  DaemonRelayServer: class {
    constructor(opts: Record<string, unknown>) {
      capturedServerOptions = opts
    }
    start = serverStart
    shutdown = serverShutdown
  }
}))

describe('daemon-relay-entry', () => {
  const registeredListeners: { event: string; listener: (...args: unknown[]) => void }[] = []

  beforeEach(() => {
    vi.clearAllMocks()
    logEntries.length = 0
    capturedServerOptions = null
    const origOn = process.on.bind(process)
    vi.spyOn(process, 'on').mockImplementation(((
      event: string,
      listener: (...args: unknown[]) => void
    ) => {
      if (event === 'uncaughtException' || event === 'SIGTERM' || event === 'SIGINT') {
        registeredListeners.push({ event, listener })
        return process
      }
      return origOn(event as NodeJS.Signals, listener)
    }) as typeof process.on)
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    registeredListeners.length = 0
    vi.restoreAllMocks()
  })

  it('does not autostart when imported under VITEST', async () => {
    await import('./daemon-relay-entry')
    expect(serverStart).not.toHaveBeenCalled()
  })

  it('wires shutdown deadline and fatal uncaughtException logging in runRelayDaemonEntry', async () => {
    const { runRelayDaemonEntry } = await import('./daemon-relay-entry')
    await runRelayDaemonEntry([
      '--socket',
      '/tmp/relay.sock',
      '--token',
      '/tmp/relay.token',
      '--log-file',
      '/tmp/relay.log'
    ])

    expect(createDaemonShutdownDeadline).toHaveBeenCalledTimes(1)

    const onShutdownRequested = capturedServerOptions?.onShutdownRequested as () => void
    const onRpcShutdown = capturedServerOptions?.onRpcShutdown as () => void
    onShutdownRequested()
    expect(startDeadline).toHaveBeenCalledTimes(1)
    onRpcShutdown()
    expect(cancelDeadline).toHaveBeenCalledTimes(1)

    const uncaught = registeredListeners.find((entry) => entry.event === 'uncaughtException')
    expect(uncaught).toBeDefined()
    const boom = new Error('relay boom')
    expect(() => uncaught?.listener(boom)).toThrow('relay boom')
    expect(logEntries).toContainEqual(
      expect.objectContaining({
        event: 'uncaught-exception-fatal',
        details: expect.objectContaining({ name: 'Error', message: 'relay boom' })
      })
    )
    expect(closeLog).toHaveBeenCalledTimes(1)
  })
})
