import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getMacDaemonTccAttributionHealth } from './daemon-tcc-attribution'

const readVerifiedDaemonPid = vi.fn()
const inspectMacProcessCodeIdentity = vi.fn()

vi.mock('../endpoint/identity/daemon-pid-identity', () => ({
  readVerifiedDaemonPid: (...args: unknown[]) => readVerifiedDaemonPid(...args)
}))

vi.mock('../executable-host/macos/daemon-mac-code-identity', () => ({
  inspectMacProcessCodeIdentity: (...args: unknown[]) => inspectMacProcessCodeIdentity(...args)
}))

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

describe('getMacDaemonTccAttributionHealth', () => {
  let runtimeDir: string
  let spawnerPath: string

  beforeEach(() => {
    runtimeDir = mkdtempSync(join(tmpdir(), 'orca-tcc-attr-'))
    spawnerPath = join(runtimeDir, 'Orca')
    writeFileSync(spawnerPath, '')
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    readVerifiedDaemonPid.mockReset()
    inspectMacProcessCodeIdentity.mockReset()
  })

  afterEach(() => {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
    rmSync(runtimeDir, { recursive: true, force: true })
  })

  it('reports severed when spawnerExecPath exists after an in-place update but the daemon image is unlinked', async () => {
    readVerifiedDaemonPid.mockResolvedValue({ pid: 3337, spawnerExecPath: spawnerPath })
    inspectMacProcessCodeIdentity.mockResolvedValue({
      identity: 'unresolvable',
      executablePath: null
    })

    const health = await getMacDaemonTccAttributionHealth(
      runtimeDir,
      join(runtimeDir, 'daemon.sock'),
      join(runtimeDir, 'daemon.token')
    )

    expect(health).toBe('severed')
  })

  it('does not cache parked intact results across mid-run bundle deletion', async () => {
    writeFileSync(
      join(runtimeDir, 'daemon-v1.pid'),
      JSON.stringify({ pid: 3337, spawnerExecPath: spawnerPath })
    )
    readVerifiedDaemonPid.mockResolvedValue({ pid: 3337, spawnerExecPath: spawnerPath })
    inspectMacProcessCodeIdentity
      .mockResolvedValueOnce({
        identity: 'parked',
        executablePath:
          '/private/var/folders/T/com.stablyai.orca.ShipIt.old/Orca.app/Contents/Frameworks/Orca Helper'
      })
      .mockResolvedValueOnce({ identity: 'unresolvable', executablePath: null })

    const first = await getMacDaemonTccAttributionHealth(
      runtimeDir,
      join(runtimeDir, 'daemon.sock'),
      join(runtimeDir, 'daemon.token'),
      1
    )
    const second = await getMacDaemonTccAttributionHealth(
      runtimeDir,
      join(runtimeDir, 'daemon.sock'),
      join(runtimeDir, 'daemon.token'),
      1
    )

    expect(first).toBe('intact')
    expect(second).toBe('severed')
  })

  it('reuses a severed unresolvable verdict for the same PID record', async () => {
    writeFileSync(
      join(runtimeDir, 'daemon-v1.pid'),
      JSON.stringify({ pid: 4444, spawnerExecPath: spawnerPath })
    )
    readVerifiedDaemonPid.mockResolvedValue({ pid: 4444, spawnerExecPath: spawnerPath })
    inspectMacProcessCodeIdentity
      .mockResolvedValueOnce({ identity: 'unresolvable', executablePath: null })
      .mockResolvedValueOnce({
        identity: 'resolved',
        executablePath: '/Applications/Orca.app/Contents/Frameworks/Orca Helper'
      })

    const first = await getMacDaemonTccAttributionHealth(
      runtimeDir,
      join(runtimeDir, 'daemon.sock'),
      join(runtimeDir, 'daemon.token'),
      1
    )
    const second = await getMacDaemonTccAttributionHealth(
      runtimeDir,
      join(runtimeDir, 'daemon.sock'),
      join(runtimeDir, 'daemon.token'),
      1
    )

    expect(first).toBe('severed')
    expect(second).toBe('severed')
  })

  it('caches a resolved verdict within its TTL for the same PID record', async () => {
    writeFileSync(
      join(runtimeDir, 'daemon-v1.pid'),
      JSON.stringify({ pid: 5555, spawnerExecPath: spawnerPath })
    )
    readVerifiedDaemonPid.mockResolvedValue({ pid: 5555, spawnerExecPath: spawnerPath })
    inspectMacProcessCodeIdentity
      .mockResolvedValueOnce({
        identity: 'resolved',
        executablePath: '/Applications/Orca.app/Contents/Frameworks/Orca Helper'
      })
      .mockResolvedValueOnce({ identity: 'unresolvable', executablePath: null })

    const first = await getMacDaemonTccAttributionHealth(
      runtimeDir,
      join(runtimeDir, 'daemon.sock'),
      join(runtimeDir, 'daemon.token'),
      1
    )
    const second = await getMacDaemonTccAttributionHealth(
      runtimeDir,
      join(runtimeDir, 'daemon.sock'),
      join(runtimeDir, 'daemon.token'),
      1
    )

    expect(first).toBe('intact')
    expect(second).toBe('intact')
  })

  it('reports unknown when the live code-identity probe fails', async () => {
    readVerifiedDaemonPid.mockResolvedValue({ pid: 3337, spawnerExecPath: spawnerPath })
    inspectMacProcessCodeIdentity.mockResolvedValue({
      identity: 'probe-failed',
      executablePath: null
    })

    const health = await getMacDaemonTccAttributionHealth(
      runtimeDir,
      join(runtimeDir, 'daemon.sock'),
      join(runtimeDir, 'daemon.token')
    )

    expect(health).toBe('unknown')
  })

  it('reports severed when spawnerExecPath is missing', async () => {
    rmSync(spawnerPath)
    readVerifiedDaemonPid.mockResolvedValue({ pid: 3337, spawnerExecPath: spawnerPath })

    const health = await getMacDaemonTccAttributionHealth(
      runtimeDir,
      join(runtimeDir, 'daemon.sock'),
      join(runtimeDir, 'daemon.token')
    )

    expect(health).toBe('severed')
  })

  it('reports unknown when spawnerExecPath is missing from the record and the live image resolves', async () => {
    readVerifiedDaemonPid.mockResolvedValue({ pid: 3337, spawnerExecPath: null })
    inspectMacProcessCodeIdentity.mockResolvedValue({
      identity: 'resolved',
      executablePath: '/Applications/Orca.app/Contents/Frameworks/Orca Helper'
    })

    const health = await getMacDaemonTccAttributionHealth(
      runtimeDir,
      join(runtimeDir, 'daemon.sock'),
      join(runtimeDir, 'daemon.token')
    )

    expect(health).toBe('unknown')
  })
})
