import { afterEach, expect, it, vi } from 'vitest'
import { reopenSshTunnelBeforeControlDial } from './runtime-environment-control-tunnel'
import { resolveManagedRuntimeEnvironment } from './runtime-environment-managed-tunnel'

const ssh = vi.hoisted(() => {
  const rearms: number[] = []
  return { status: 'reconnection-failed', rearms }
})

vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_userDataPath: string, id: string) => ({
    id,
    connectionDependency: 'ssh-tunnel',
    sshAccess: { sshTargetId: 'box' }
  })
}))
vi.mock('../../../ssh/targets/ssh-target-registry', () => ({
  getSshConnectionManager: () => ({
    getState: () => ({ status: ssh.status }),
    getConnection: () => ({
      getState: () => ({ status: ssh.status }),
      retryAfterNetworkReturn: (nowMs: number) => ssh.rearms.push(nowMs) > 0
    })
  })
}))
vi.mock('./runtime-environment-managed-tunnel', () => ({
  resolveManagedRuntimeEnvironment: vi.fn(async () => undefined)
}))

afterEach(() => {
  vi.useRealTimers()
})

const HOUR_MS = 3_600_000

/** The control socket redials every 30 s (its active backoff cap) for `hours`. */
async function redialFor(hours: number): Promise<void> {
  for (let elapsed = 0; elapsed < hours * HOUR_MS; elapsed += 30_000) {
    await reopenSshTunnelBeforeControlDial('/user-data', 'env')
    vi.setSystemTime(Date.now() + 30_000)
  }
}

it('re-arms an SSH reconnect ladder that gave up only a bounded number of times per outage', async () => {
  vi.useFakeTimers({ now: 0 })
  await redialFor(24)
  // SSH redials stop after a while, and the hook never starts a fresh sign-in of its own.
  expect(ssh.rearms.length).toBeGreaterThan(0)
  expect(ssh.rearms.filter((at) => at > 3 * HOUR_MS)).toEqual([])
  expect(resolveManagedRuntimeEnvironment).not.toHaveBeenCalled()

  // Once SSH is back, the tunnel is rebuilt over it and the next outage gets re-arms again.
  ssh.status = 'connected'
  await reopenSshTunnelBeforeControlDial('/user-data', 'env')
  expect(resolveManagedRuntimeEnvironment).toHaveBeenCalledTimes(1)
  ssh.status = 'reconnection-failed'
  const spent = ssh.rearms.length
  await redialFor(1)
  expect(ssh.rearms.length).toBeGreaterThan(spent)
})
