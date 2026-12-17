// A recovery launch the slot guard refuses must say why, and only a mutex wait stays a silent retry.
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { sshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import type * as InstallLockModule from '../install/remote-install-lock'
import { RemoteInstallLockBusyError } from '../install/remote-install-lock'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { posixSlotLaunchGuardCommands } from '../install/orcad-remote-pid-marker'
import { FakeOrcadHost, NEW, OLD } from './orcad-activation-host-test-harness'
import { recoverInterruptedOrcadActivation } from './orcad-activation-recovery'
import { serializeOrcadActivationTransaction } from './orcad-activation-transaction'
import {
  createOrcadActivationTransaction,
  withOrcadActivationIncumbentStopped
} from './orcad-activation-transaction-transitions'
import { emptyOrcadActivationRecord, withActivatedVersion } from './orcad-activation-record'
import { describeOrcadLaunchBlocked, orcadLaunchBlockedReason } from './orcad-launch-blocked'
import { orcadLaunchCommand } from '../install/orcad-remote-launch'

const transport = vi.hoisted((): { host: FakeOrcadHost | null; launchBlocked: string | null } => ({
  host: null,
  launchBlocked: null
}))
vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => {
  const actual = await original<typeof ExecCommandModule>()
  return {
    ...actual,
    execCommand: async (_conn: unknown, command: string) => {
      // The slot launch guard refuses before spawning, as on a host it cannot prove ownerless.
      if (transport.launchBlocked !== null && command.includes('nohup')) {
        throw actual.sshCommandExitError(
          command,
          1,
          `ORCAD_LAUNCH_BLOCKED\nORCAD_LAUNCH_BLOCKED_REASON=${transport.launchBlocked}\n`
        )
      }
      return transport.host?.exec(command)
    }
  }
})
vi.mock('../install/remote-install-lock', async (original) => ({
  ...(await original<typeof InstallLockModule>()),
  acquireInstallLock: async (...args: Parameters<typeof InstallLockModule.acquireInstallLock>) => {
    if (!transport.host?.acquireFence(args[3])) {
      throw new RemoteInstallLockBusyError(args[1], 0)
    }
  }
}))

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
const slot = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the simulated host answers every command.
  conn: {} as OrcadHostTransport,
  host: getRemoteHostPlatform('linux-x64'),
  remoteHome: '/home/u',
  nodePath: '/usr/bin/node',
  userDataDir: '/home/u/.orca',
  bindHost: '127.0.0.1',
  port: 7777,
  sleep: async () => undefined
}

afterEach(() => {
  transport.host = null
  transport.launchBlocked = null
})

/** An update stopped the incumbent, then its desktop vanished: the fence is ownerless and OLD is dead. */
function interruptedHost(launchBlocked: string | null): FakeOrcadHost {
  const host = FakeOrcadHost.deployedOld()
  host.alive.clear()
  const recordBefore = withActivatedVersion(emptyOrcadActivationRecord(), OLD, null, new Date(0))
  host.record = JSON.stringify(recordBefore)
  host.journal = serializeOrcadActivationTransaction(
    withOrcadActivationIncumbentStopped(
      createOrcadActivationTransaction({
        transactionId: '7f1c2a7e-6c1b-4a8e-9f0e-0a1b2c3d4e5f',
        candidateVersion: NEW,
        recordBefore,
        snapshotDirName: 'pre-0.2.0+bb01-1000',
        now: new Date(1000)
      }),
      new Date(1000)
    )
  )
  host.fence = true
  transport.launchBlocked = launchBlocked
  transport.host = host
  return host
}

describe('recovery whose relaunch the slot guard refuses', () => {
  it('names the refusing check instead of an unverifiable retry, and finishes once it clears', async () => {
    const host = interruptedHost('F:BAD_META:11')
    const refused = await recoverInterruptedOrcadActivation(slot)
    expect(refused).toMatchObject({ outcome: 'refused', code: 'orcad_recovery_launch_blocked' })
    expect('reason' in refused ? refused.reason : '').toContain('launch check F:BAD_META:11')
    // Nothing was started, so the journal and an ownerless fence stay for the next connect.
    expect(host.journal).not.toBeNull()
    expect(host.alive.size).toBe(0)

    transport.launchBlocked = null
    await expect(recoverInterruptedOrcadActivation(slot)).resolves.toMatchObject({
      outcome: 'recovered',
      resolution: 'restored-incumbent'
    })
    expect(host.journal).toBeNull()
    expect(host.alive).toEqual(new Set([OLD]))
  })

  it.each(['M1', 'M2', 'M3', 'P1', 'F:UNKNOWN:11', 'F:BUSY:11', 'U:UNKNOWN', 'U:BUSY'])(
    'keeps %s, which can clear by itself, a retried refusal that says to connect again',
    async (code) => {
      interruptedHost(code)
      const refused = await recoverInterruptedOrcadActivation(slot)
      expect(refused).toMatchObject({ outcome: 'refused', code: 'orcad_recovery_unverifiable' })
      const reason = 'reason' in refused ? refused.reason : ''
      expect(reason).toContain(`launch check ${code}`)
      expect(reason).toContain('connect again in a moment')
      expect(reason).not.toContain('wsl --terminate')
    }
  )

  it.each(['P2', 'S1', 'U1', 'U2', 'U:REFUSED', 'F:MISSING_SOCK:11'])(
    'surfaces %s with what to clear on the host',
    async (code) => {
      interruptedHost(code)
      const refused = await recoverInterruptedOrcadActivation(slot)
      expect(refused).toMatchObject({ outcome: 'refused', code: 'orcad_recovery_launch_blocked' })
      expect('reason' in refused ? refused.reason : '').toContain('wsl --terminate')
    }
  )
})

describe('the guard reason codes', () => {
  it('spells out every fixed code the launch guard can print', () => {
    const guard = [
      ...posixSlotLaunchGuardCommands({
        host: getRemoteHostPlatform('linux-x64'),
        lockPath: '/x/launch.lock',
        pidFile: '/x/pid',
        readinessFile: '/x/ready',
        slotBootTag: 'tag',
        crossNsProbe: 'echo UNKNOWN',
        launcher: '',
        server: '',
        standalone: ''
      }),
      orcadLaunchCommand(getRemoteHostPlatform('linux-x64'), {
        remoteInstallDir: '/home/u/.orca-remote/orcad-0.1.0+aa01',
        nodePath: '/usr/bin/node',
        fullVersion: '0.1.0+aa01',
        userDataDir: '/home/u/.orca',
        bindHost: '127.0.0.1',
        port: 7777,
        activationRoot: '/home/u/.orca-remote/.orcad-activation-transaction'
      })
    ].join(' ')
    const codes = [...guard.matchAll(/(?:orcad_guard_abort|_o\d+) "?([A-Z][A-Z0-9]?:?[A-Z_]*)/gu)]
      .map((match) => match[1])
      .filter((code) => /^[A-Z][0-9]$/u.test(code))
    expect(new Set(codes)).toEqual(new Set(['M1', 'M2', 'M3', 'P1', 'P2', 'S1', 'U1', 'U2']))
    for (const code of codes) {
      expect(describeOrcadLaunchBlocked(code)).not.toContain('a launch check failed')
    }
  })
})

describeOnPosix('the guard abort line', () => {
  it('carries a sanitized reason that recovery reads back', () => {
    const abort = posixSlotLaunchGuardCommands({
      host: getRemoteHostPlatform('linux-x64'),
      lockPath: '/x/launch.lock',
      pidFile: '/x/pid',
      readinessFile: '/x/ready',
      slotBootTag: 'tag',
      crossNsProbe: 'echo UNKNOWN',
      launcher: '',
      server: '',
      standalone: ''
    }).find((command) => command.includes('orcad_guard_abort() {'))
    expect(abort).toBeDefined()
    const definition = /orcad_guard_abort\(\) \{.*?exit 1; \};/u.exec(abort!)?.[0]
    expect(definition).toBeDefined()
    const run = spawnSync('/bin/sh', ['-c', `${definition} orcad_guard_abort 'F:BAD META;$y:11'`], {
      encoding: 'utf8'
    })
    expect(run.status).toBe(1)
    const error = sshCommandExitError('launch', 1, run.stdout)
    expect(orcadLaunchBlockedReason(error)).toBe('F:BAD_META__y:11')
    expect(
      orcadLaunchBlockedReason(
        sshCommandExitError('launch', 1, 'ORCAD_LAUNCH_SPAWNED\n1\nORCAD_LAUNCH_BLOCKED\n')
      )
    ).toBeNull()
  })
})
