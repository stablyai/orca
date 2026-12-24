import { beforeEach, describe, expect, it, vi } from 'vitest'
import { connectCandidateRustPtyHost } from './node-pty-fallback'

const { connectDetached } = vi.hoisted(() => ({ connectDetached: vi.fn() }))

vi.mock('./rust-pty-host-client', () => ({
  RustPtyHostClient: class {
    static connectDetached = connectDetached
    readonly isDetachedHost = false
  }
}))

vi.mock('./rust-pty-host-endpoint', () => ({
  ensureDetachedRustPtyHostServer: vi.fn(async () => {}),
  resolveDetachedRustPtyHostEndpoint: (dir: string) => ({ dir })
}))

const detachedClient = (hostPid: number) => ({
  hostPid,
  isDetachedHost: true,
  shutdown: vi.fn(async () => {})
})

const connect = (
  retireOrphanedHost: (hostPid: number, shutdownHost: () => Promise<void>) => Promise<boolean>
) =>
  connectCandidateRustPtyHost({
    binaryPath: '/bin/orca-terminal-host',
    detachedRuntimeDir: '/run/orca',
    retireOrphanedHost,
    skipPrivateFallback: false,
    onClosed: () => {}
  })

describe('connectCandidateRustPtyHost orphaned host retirement', () => {
  beforeEach(() => connectDetached.mockReset())

  it('reconnects to a fresh host after retiring the crashed owner host', async () => {
    const orphan = detachedClient(100)
    const fresh = detachedClient(200)
    connectDetached.mockResolvedValueOnce(orphan).mockResolvedValueOnce(fresh)

    const client = await connect(async (hostPid, shutdownHost) => {
      await shutdownHost()
      return hostPid === 100
    })

    expect(client).toBe(fresh)
    expect(orphan.shutdown).toHaveBeenCalledTimes(1)
  })

  it('falls back to a private host when the orphaned host survives retirement', async () => {
    connectDetached.mockResolvedValueOnce(detachedClient(100))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const client = await connect(async () => {
      throw new Error('orphaned terminal host is still running')
    })

    warn.mockRestore()
    expect(client?.isDetachedHost).toBe(false)
  })
})
