import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    getTarget: () => ({ id: 'box', label: 'box', host: 'box', port: 22, username: 'me' }),
    getSystemSshBuildArgsOptions: () => ({}),
    sharedLoginSocketPath: () => ssh.sharedLoginSocket,
    usesSystemSshTransport: () => ssh.usesSystemSsh,
    hasCachedCredential: () => ssh.signInCached,
    retryAfterNetworkReturn: (nowMs: number) => rearms.push(nowMs) > 0
  }
  const ssh = {
    targetId: 'box',
    status: 'reconnection-failed',
    usesSystemSsh: false,
    sharedLoginSocket: '',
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

// Catches a background redial signing in, and so prompting, once system SSH's shared login has died.
it.runIf(process.platform !== 'win32')(
  'prepares over system SSH only through a shared login that is already live',
  async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'orca-control-tunnel-'))
    const sshPath = join(scratch, 'ssh')
    const socket = join(scratch, 'master')
    const fakeSsh = `#!/bin/sh
echo "$*" >> "$0.log"
case " $* " in
  *" -G "*) echo 'controlpath ${socket}' ;;
  *" -O check "*)
    if [ -f "$0.live" ]; then echo 'Master running (pid=${process.pid})' >&2; else exit 255; fi ;;
  *) echo login >> "$0.logins" ;;
esac
`
    writeFileSync(sshPath, fakeSsh, { mode: 0o755 })
    writeFileSync(socket, '')
    vi.stubEnv('ORCA_SYSTEM_SSH_PATH', sshPath)
    ssh.status = 'connected'
    ssh.usesSystemSsh = true
    ssh.sharedLoginSocket = socket
    vi.mocked(resolveManagedRuntimeEnvironment).mockClear()
    try {
      await reopenSshTunnelBeforeControlDial('/user-data', 'env')
      expect(readFileSync(`${sshPath}.log`, 'utf8')).toContain('-O check')
      expect(resolveManagedRuntimeEnvironment).not.toHaveBeenCalled()

      writeFileSync(`${sshPath}.live`, '')
      await reopenSshTunnelBeforeControlDial('/user-data', 'env')
      expect(resolveManagedRuntimeEnvironment).toHaveBeenCalledTimes(1)
      expect(existsSync(`${sshPath}.logins`)).toBe(false)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
)
