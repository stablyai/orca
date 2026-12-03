import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tryLiveHandoverToRustDaemon } from './rust-daemon-handover'
import { terminateLaunchedDaemonChild } from './daemon-launched-child'
import { tryLaunchRustDaemon } from './rust-daemon-launch'

vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(async () => 'staging-token'),
  rm: vi.fn(async () => {})
}))
vi.mock('../endpoint/identity/daemon-endpoint-incarnation', () => ({
  readDaemonPidRecordAsync: vi.fn(async () => ({ entryPath: '/incumbent/daemon.js' }))
}))
vi.mock('../../telemetry/rust-native-daemon-telemetry', () => ({
  trackRustNativeDaemonLaunch: vi.fn()
}))
vi.mock('./daemon-launched-child', () => ({
  terminateLaunchedDaemonChild: vi.fn(async () => {})
}))
vi.mock('./rust-daemon-launch', () => ({ tryLaunchRustDaemon: vi.fn() }))

type SentRequest = { type: string; payload: Record<string, unknown> | undefined }

class ScriptedDaemonClient {
  sent: SentRequest[] = []
  constructor(
    private readonly respond: (
      type: string,
      payload: Record<string, unknown> | undefined
    ) => unknown
  ) {}
  async ensureConnectedWithin(): Promise<void> {}
  disconnect(): void {}
  async request(type: string, payload: Record<string, unknown> | undefined): Promise<unknown> {
    this.sent.push({ type, payload })
    return this.respond(type, payload)
  }
  sentOfType(type: string): SentRequest[] {
    return this.sent.filter((r) => r.type === type)
  }
}

const constructedClients: ScriptedDaemonClient[] = []
vi.mock('../transport/client/daemon-client', () => ({
  DaemonClient: function (): ScriptedDaemonClient {
    const next = constructedClients.shift()
    if (!next) {
      throw new Error('No scripted DaemonClient queued for construction')
    }
    return next
  }
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handover reads only these launch params.
const params = {
  entryPath: '/rust/orca-terminal-host',
  userDataPath: '/tmp/user-data',
  socketPath: '/tmp/daemon-v67.sock',
  tokenPath: '/tmp/daemon-v67.token',
  pidPath: '/tmp/daemon-v67.pid',
  launchNonce: 'nonce',
  macosLoginSessionWatch: false
} as never

const BIN_PATH = '/rust/orca-terminal-host'

function stageDaemon(respond: (type: string, payload: unknown) => unknown): {
  stagedClient: ScriptedDaemonClient
  child: { pid: number }
} {
  const stagedClient = new ScriptedDaemonClient(respond)
  const child = { pid: 4242 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handover reads only child+client.
  vi.mocked(tryLaunchRustDaemon).mockResolvedValue({ child, client: stagedClient } as never)
  return { stagedClient, child }
}

beforeEach(() => {
  vi.clearAllMocks()
  constructedClients.length = 0
})

describe('live handover retirement protocol', () => {
  it('an incumbent that retires with the export is never sent a shutdown', async () => {
    const { stagedClient } = stageDaemon((type) => {
      if (type === 'rebindEndpoint') {
        return {}
      }
      throw new Error(`unexpected staged request ${type}`)
    })
    const incumbent = new ScriptedDaemonClient((type) => {
      if (type === 'exportSessions') {
        return { exported: 2, sessionIds: ['a', 'b'], retiring: true }
      }
      return { retiring: false }
    })
    const canonical = new ScriptedDaemonClient(() => ({}))
    constructedClients.push(incumbent, canonical)

    const result = await tryLiveHandoverToRustDaemon(params, BIN_PATH)
    expect(result?.ownsTransferredSessions).toBe(true)
    expect(incumbent.sentOfType('shutdownIfIdle')).toHaveLength(0)
    expect(incumbent.sentOfType('shutdown')).toHaveLength(0)
    expect(stagedClient.sentOfType('rebindEndpoint')).toHaveLength(1)
  })

  it('a refusal drains newly admitted sessions by re-export instead of forcing shutdown', async () => {
    stageDaemon((type) => (type === 'rebindEndpoint' ? {} : {}))
    let exportCalls = 0
    let idleAsks = 0
    const incumbent = new ScriptedDaemonClient((type) => {
      if (type === 'exportSessions') {
        exportCalls += 1
        return { exported: 1, sessionIds: [`s${exportCalls}`] }
      }
      if (type === 'shutdownIfIdle') {
        idleAsks += 1
        // A PTY was admitted between export and retirement; the second ask finds it drained.
        return { retiring: idleAsks > 1 }
      }
      throw new Error(`unexpected incumbent request ${type}`)
    })
    const canonical = new ScriptedDaemonClient(() => ({}))
    constructedClients.push(incumbent, canonical)

    const result = await tryLiveHandoverToRustDaemon(params, BIN_PATH)
    expect(result?.ownsTransferredSessions).toBe(true)
    expect(exportCalls).toBe(2)
    // Retry exports must not carry `retire`: its pre-census could refuse after sessions moved.
    const [first, second] = incumbent.sentOfType('exportSessions')
    expect(first.payload?.retire).toBe(true)
    expect(second.payload?.retire).toBeUndefined()
    expect(incumbent.sentOfType('shutdown')).toHaveLength(0)
  })

  it('a lost export reply never kills the staged daemon that refuses to retire', async () => {
    const { stagedClient } = stageDaemon((type) => {
      if (type === 'shutdownIfIdle') {
        // The staged daemon adopted PTYs from the half-finished transfer; it refuses.
        return { retiring: false }
      }
      throw new Error(`unexpected staged request ${type}`)
    })
    const incumbent = new ScriptedDaemonClient((type) => {
      if (type === 'exportSessions') {
        throw new Error('request timed out')
      }
      return { retiring: false }
    })
    constructedClients.push(incumbent)

    const result = await tryLiveHandoverToRustDaemon(params, BIN_PATH)
    expect(result).toBeNull()
    expect(stagedClient.sentOfType('shutdownIfIdle')).toHaveLength(1)
    expect(terminateLaunchedDaemonChild).not.toHaveBeenCalled()
  })

  it('a lost export reply reaps the staged daemon once it proves it adopted nothing', async () => {
    const { child } = stageDaemon((type) => {
      if (type === 'shutdownIfIdle') {
        return { retiring: true }
      }
      throw new Error(`unexpected staged request ${type}`)
    })
    const incumbent = new ScriptedDaemonClient(() => {
      throw new Error('request timed out')
    })
    constructedClients.push(incumbent)

    const result = await tryLiveHandoverToRustDaemon(params, BIN_PATH)
    expect(result).toBeNull()
    expect(terminateLaunchedDaemonChild).toHaveBeenCalledWith(child)
  })
})
