import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { reopenSshTunnelBeforeControlDial } from './runtime-environment-control-tunnel'
import { resolveManagedRuntimeEnvironment } from './runtime-environment-managed-tunnel'
import { resetSshRearms } from '../../../ssh/connection/reconnect/ssh-reconnect-rearm-budget'
import { sshConnectionHeldForReuse } from '../../../ssh/connection/ssh-connection-reuse-scope'

const ssh = vi.hoisted(() => {
  const rearms: number[] = []
  const heldDuringPreparation: unknown[] = []
  const connection = {
    getState: () => ({ status: ssh.status }),
    getConnectGeneration: () => 1,
    getTarget: () => ({ id: 'box', label: 'box', host: 'box', port: 22, username: 'me' }),
    getSystemSshBuildArgsOptions: () => ({ env: { SSH_ASKPASS: '/asks-the-user' } }),
    usesSystemSshTransport: () => ssh.usesSystemSsh,
    hasCachedCredential: () => ssh.signInCached,
    retryAfterNetworkReturn: (nowMs: number) => rearms.push(nowMs) > 0
  }
  const ssh = {
    targetId: 'box',
    status: 'reconnection-failed',
    usesSystemSsh: false,
    signInAsks: false,
    signInCached: false,
    rearms,
    connection,
    heldDuringPreparation
  }
  return ssh
})

vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_userDataPath: string, id: string) => ({
    id,
    connectionDependency: 'ssh-tunnel',
    sshAccess: { sshTargetId: ssh.targetId }
  })
}))
vi.mock('../../../ssh/targets/ssh-target-registry', () => ({
  getSshConnectionManager: () => ({ getConnection: () => ssh.connection }),
  getSshTargetRegistryStore: () => ({
    getTarget: () => ({ lastRequiredPassphrase: ssh.signInAsks })
  })
}))
vi.mock('./runtime-environment-managed-tunnel', () => ({
  resolveManagedRuntimeEnvironment: vi.fn(async () => {
    ssh.heldDuringPreparation.push(sshConnectionHeldForReuse('box'))
  })
}))

afterEach(() => {
  ssh.targetId = 'box'
  ssh.usesSystemSsh = false
  vi.unstubAllEnvs()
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

it('re-arms an SSH reconnect ladder that gave up at widening spacing, then hourly', async () => {
  vi.useFakeTimers({ now: 0 })
  await redialFor(24)
  // Not once per redial, still within the hour after a long outage, and never a fresh sign-in.
  const minutesApart = ssh.rearms.map((at, i) => (at - (i === 0 ? 0 : ssh.rearms[i - 1])) / 60_000)
  expect(minutesApart).toEqual([1, 2, 5, 10, 30, ...Array<number>(23).fill(60)])
  expect(resolveManagedRuntimeEnvironment).not.toHaveBeenCalled()

  // SSH connecting between two redials, unseen by either, still gives the next outage re-arms.
  resetSshRearms('box')
  const spent = ssh.rearms.length
  await redialFor(1)
  expect(ssh.rearms.length).toBeGreaterThan(spent)
})

it('re-arms a host that asks for a sign-in only while it can replay one', async () => {
  vi.useFakeTimers({ now: 0 })
  resetSshRearms('box')
  const spent = ssh.rearms.length
  ssh.signInAsks = true
  await redialFor(1)
  expect(ssh.rearms.length).toBe(spent)

  ssh.signInCached = true
  await redialFor(1)
  expect(ssh.rearms.length).toBeGreaterThan(spent)
})

it('leaves the given-up ladder of a recipe VM as evidence for its resume', async () => {
  vi.useFakeTimers({ now: 0 })
  ssh.targetId = 'runtime-ssh-vm'
  const spent = ssh.rearms.length
  await redialFor(2)
  expect(ssh.rearms.length).toBe(spent)
})

it('rebuilds the tunnel over the live SSH connection alone', async () => {
  ssh.status = 'connected'
  await reopenSshTunnelBeforeControlDial('/user-data', 'env')
  expect(resolveManagedRuntimeEnvironment).toHaveBeenCalledTimes(1)
  // A redial must not undo another desktop's Stop.
  expect(resolveManagedRuntimeEnvironment).toHaveBeenCalledWith('/user-data', 'env', {
    redeployStopped: false
  })
  // Any connect the preparation makes may only reuse this connection, never replace it.
  expect(ssh.heldDuringPreparation).toEqual([ssh.connection])
  expect(sshConnectionHeldForReuse('box')).toBeNull()
})

// Catches a background redial opening a password dialog once system SSH's shared login has died.
it.runIf(process.platform !== 'win32')(
  'prepares over system SSH only while the host accepts a login without asking',
  async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'orca-control-tunnel-'))
    const installSsh = (script: string): void => {
      writeFileSync(join(scratch, 'ssh'), `#!/bin/sh\n${script}\n`)
      chmodSync(join(scratch, 'ssh'), 0o700)
    }
    vi.stubEnv('ORCA_SYSTEM_SSH_PATH', join(scratch, 'ssh'))
    ssh.status = 'connected'
    ssh.usesSystemSsh = true
    vi.mocked(resolveManagedRuntimeEnvironment).mockClear()
    try {
      installSsh('echo "Permission denied (password)." >&2; exit 255')
      await reopenSshTunnelBeforeControlDial('/user-data', 'env')
      expect(resolveManagedRuntimeEnvironment).not.toHaveBeenCalled()

      installSsh(
        'case "$*" in *BatchMode=yes*) [ -z "$SSH_ASKPASS" ] && echo ORCA-SYSTEM-SSH-OK ;; *) exit 255 ;; esac'
      )
      await reopenSshTunnelBeforeControlDial('/user-data', 'env')
      expect(resolveManagedRuntimeEnvironment).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
)
