import { beforeEach, describe, expect, it, vi } from 'vitest'
import { daemonRuntimeDirFor, relayRuntimeDirFor } from '../endpoint/publication/daemon-runtime-dir'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'

const listLiveDaemonProtocols = vi.fn()
const cleanupDaemonForProtocol = vi.fn()
const listMacDaemonJobVersions = vi.fn()
const listMacHandoverDaemonJobLabels = vi.fn()
const listMacRustDaemonJobLabels = vi.fn()
const listMacRelayDaemonJobLabels = vi.fn()
const releaseMacDaemonJob = vi.fn()

vi.mock('./daemon-generation-liveness', () => ({
  listLiveDaemonProtocols: (...args: unknown[]) => listLiveDaemonProtocols(...args)
}))
vi.mock('./daemon-protocol-cleanup', () => ({
  cleanupDaemonForProtocol: (...args: unknown[]) => cleanupDaemonForProtocol(...args)
}))
vi.mock('../executable-host/macos/macos-retired-daemon-jobs', () => ({
  listMacDaemonJobVersions: (...args: unknown[]) => listMacDaemonJobVersions(...args),
  listMacHandoverDaemonJobLabels: (...args: unknown[]) => listMacHandoverDaemonJobLabels(...args),
  listMacRustDaemonJobLabels: (...args: unknown[]) => listMacRustDaemonJobLabels(...args),
  listMacRelayDaemonJobLabels: (...args: unknown[]) => listMacRelayDaemonJobLabels(...args)
}))
vi.mock('../executable-host/macos/macos-daemon-job-state', () => ({
  releaseMacDaemonJob: (...args: unknown[]) => releaseMacDaemonJob(...args)
}))

describe('local-terminal-daemon-stop', () => {
  const userDataPath = '/tmp/topo-profile'
  const primaryDir = daemonRuntimeDirFor(userDataPath)
  const relayDir = relayRuntimeDirFor(primaryDir)

  beforeEach(() => {
    vi.clearAllMocks()
    listMacDaemonJobVersions.mockResolvedValue([])
    listMacHandoverDaemonJobLabels.mockResolvedValue([])
    listMacRustDaemonJobLabels.mockResolvedValue([])
    listMacRelayDaemonJobLabels.mockResolvedValue([])
    releaseMacDaemonJob.mockResolvedValue(true)
    cleanupDaemonForProtocol.mockResolvedValue({ cleaned: true, killedCount: 0 })
  })

  it('reports live when only a relay daemon is running', async () => {
    listLiveDaemonProtocols.mockImplementation(async (dir: string) =>
      dir === relayDir ? [PROTOCOL_VERSION] : []
    )
    const { isLocalTerminalDaemonLive } = await import('./local-terminal-daemon-stop')
    await expect(isLocalTerminalDaemonLive(userDataPath)).resolves.toBe(true)
    expect(listLiveDaemonProtocols).toHaveBeenCalledWith(primaryDir, expect.any(Array))
    expect(listLiveDaemonProtocols).toHaveBeenCalledWith(relayDir, expect.any(Array))
  })

  it('sweeps both primary and relay runtime dirs and boots out macOS relay jobs', async () => {
    let relayStopped = false
    listLiveDaemonProtocols.mockImplementation(async (dir: string) => {
      if (dir === relayDir) {
        return relayStopped ? [] : [PROTOCOL_VERSION]
      }
      return []
    })
    cleanupDaemonForProtocol.mockImplementation(async (dir: string) => {
      if (dir === relayDir) {
        relayStopped = true
      }
      return { cleaned: true, killedCount: 0 }
    })
    listMacHandoverDaemonJobLabels.mockResolvedValue([
      `com.stablyai.orca.terminal.0123456789abcdef.v${PROTOCOL_VERSION}.primary-ho`
    ])
    listMacRelayDaemonJobLabels.mockResolvedValue([
      `com.brandonhsz.topo.terminal.0123456789abcdef.v${PROTOCOL_VERSION}.relay`
    ])

    const { stopLocalTerminalDaemons } = await import('./local-terminal-daemon-stop')
    await stopLocalTerminalDaemons(userDataPath)

    expect(cleanupDaemonForProtocol).toHaveBeenCalledWith(relayDir, PROTOCOL_VERSION)
    if (process.platform === 'darwin') {
      expect(releaseMacDaemonJob).toHaveBeenCalledWith(
        expect.stringContaining(`.v${PROTOCOL_VERSION}.primary-ho`),
        expect.any(Number)
      )
      expect(releaseMacDaemonJob).toHaveBeenCalledWith(
        expect.stringContaining(`.v${PROTOCOL_VERSION}.relay`),
        expect.any(Number)
      )
    }
  })
})
