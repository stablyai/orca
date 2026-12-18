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
type CapturedServerOptions = { onShutdownRequested?: () => void; onRpcShutdown?: () => void }
let capturedServerOptions: CapturedServerOptions | null = null

vi.mock('../memory/host-malloc-tunables', () => ({
  claimHostMallocTunables: vi.fn()
}))
vi.mock(import('../ipc/pty/host-env/host-process-bootstrap'), async (original) => ({
  ...(await original()),
  dropInheritedOrcaIdentityEnv: vi.fn()
}))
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
    constructor(opts: CapturedServerOptions) {
      capturedServerOptions = opts
    }
    start = serverStart
    shutdown = serverShutdown
  }
}))

function snapshotProcessListeners() {
  return {
    uncaughtException: process.listeners('uncaughtException'),
    sigterm: process.listeners('SIGTERM'),
    sigint: process.listeners('SIGINT'),
    exit: process.listeners('exit')
  }
}

function removeAdded<L>(current: readonly L[], before: readonly L[], remove: (l: L) => void): void {
  for (const listener of current) {
    if (!before.includes(listener)) {
      remove(listener)
    }
  }
}

describe('daemon-relay-entry', () => {
  let listenersBefore = snapshotProcessListeners()

  beforeEach(() => {
    vi.clearAllMocks()
    logEntries.length = 0
    capturedServerOptions = null
    listenersBefore = snapshotProcessListeners()
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code})`)
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    // The entry registers real process listeners; leave none behind on the test worker.
    const now = snapshotProcessListeners()
    removeAdded(now.uncaughtException, listenersBefore.uncaughtException, (l) =>
      process.removeListener('uncaughtException', l)
    )
    removeAdded(now.sigterm, listenersBefore.sigterm, (l) => process.removeListener('SIGTERM', l))
    removeAdded(now.sigint, listenersBefore.sigint, (l) => process.removeListener('SIGINT', l))
    removeAdded(now.exit, listenersBefore.exit, (l) => process.removeListener('exit', l))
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

    const { onShutdownRequested, onRpcShutdown } = capturedServerOptions ?? {}
    expect(onShutdownRequested).toBeDefined()
    expect(onRpcShutdown).toBeDefined()
    onShutdownRequested?.()
    expect(startDeadline).toHaveBeenCalledTimes(1)
    expect(() => onRpcShutdown?.()).toThrow('process.exit(0)')
    expect(cancelDeadline).toHaveBeenCalledTimes(1)

    const uncaught = process
      .listeners('uncaughtException')
      .find((listener) => !listenersBefore.uncaughtException.includes(listener))
    expect(uncaught).toBeDefined()
    const boom = new Error('relay boom')
    expect(() => uncaught?.(boom, 'uncaughtException')).toThrow('relay boom')
    expect(logEntries).toContainEqual(
      expect.objectContaining({
        event: 'uncaught-exception-fatal',
        details: expect.objectContaining({ name: 'Error', message: 'relay boom' })
      })
    )
    expect(closeLog).toHaveBeenCalledTimes(1)
  })
})
