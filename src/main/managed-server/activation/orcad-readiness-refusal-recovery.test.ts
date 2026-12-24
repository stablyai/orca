// Recovery whose relaunch's readiness wait ends early on a refused transport must leave the host as
// the old run to the startup deadline did: same answer, journal and fence, and no other command.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type * as InstallLockModule from '../install/remote-install-lock'
import { RemoteInstallLockBusyError } from '../install/remote-install-lock'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { FakeOrcadHost, isReadinessRead, NEW, OLD } from './orcad-activation-host-test-harness'
import { recoverInterruptedOrcadActivation } from './orcad-activation-recovery'
import { serializeOrcadActivationTransaction } from './orcad-activation-transaction'
import {
  createOrcadActivationTransaction,
  withOrcadActivationIncumbentStopped,
  withOrcadActivationStopRequest
} from './orcad-activation-transaction-transitions'
import { emptyOrcadActivationRecord, withActivatedVersion } from './orcad-activation-record'

const transport = vi.hoisted((): { host: FakeOrcadHost | null; readFailure: Error | null } => ({
  host: null,
  readFailure: null
}))
vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => ({
  ...(await original<typeof ExecCommandModule>()),
  execCommand: async (_conn: unknown, command: string) => {
    if (transport.readFailure && command.includes('orcad_readiness_polls')) {
      transport.host?.commands.push(command)
      throw transport.readFailure
    }
    return transport.host?.exec(command)
  }
}))
vi.mock('../install/remote-install-lock', async (original) => ({
  ...(await original<typeof InstallLockModule>()),
  acquireInstallLock: async (...args: Parameters<typeof InstallLockModule.acquireInstallLock>) => {
    if (!transport.host?.acquireFence(args[3])) {
      throw new RemoteInstallLockBusyError(args[1], 0)
    }
  }
}))

/** What a WSL no-boot connect's transport throws once its distro stopped: it starts nothing more. */
class TransportRefusedError extends Error {
  readonly transportRefused = true
}

const START = 1_000_000
let now = START
const slot = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the simulated host answers every command.
  conn: {} as OrcadHostTransport,
  host: getRemoteHostPlatform('linux-x64'),
  remoteHome: '/home/u',
  nodePath: '/usr/bin/node',
  userDataDir: '/home/u/.orca',
  bindHost: '127.0.0.1',
  port: 7777,
  readinessTimeoutMs: 180_000,
  // The wait's clock moves only when it sleeps.
  sleep: async (ms: number) => {
    now += ms
    vi.setSystemTime(now)
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  now = START
  vi.setSystemTime(now)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  transport.host = null
  transport.readFailure = null
})

/** An update stopped the incumbent, then its desktop vanished: the fence is ownerless and OLD is dead. */
function interruptedHost(): FakeOrcadHost {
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
  transport.host = host
  return host
}

it('retains the update journal while a claimed chat-preserving stop can still take effect', async () => {
  const host = FakeOrcadHost.deployedOld()
  transport.host = host
  const transaction = createOrcadActivationTransaction({
    transactionId: '8410e076-1e4d-4010-ac88-a366563df21d',
    candidateVersion: NEW,
    recordBefore: withActivatedVersion(emptyOrcadActivationRecord(), OLD, null, new Date(0)),
    snapshotDirName: 'pre-0.2.0+bb01-1000',
    now: new Date(1000)
  })
  host.fence = true
  host.dispatched.add(transaction.transactionId)
  host.managedStop = 'stays-dispatched'
  host.journal = serializeOrcadActivationTransaction(
    withOrcadActivationStopRequest(
      transaction,
      {
        version: OLD,
        runtimeId: 'r1',
        instance: {
          pid: 1,
          startedAtMs: null,
          nonce: `nonce-${OLD}`,
          lockPath: '/home/u/.orca/orcad.lock'
        }
      },
      61_000
    )
  )
  expect(await recoverInterruptedOrcadActivation(slot)).toMatchObject({
    outcome: 'refused',
    code: 'orcad_recovery_update_stop_unsettled'
  })
  expect(host.fence).toBe(true)
  expect(host.journal).toContain('stop-requested')
  expect(host.journal).toContain(transaction.transactionId)
  expect(host.activeVersion()).toBe(OLD)
})

/** Each run takes the fence under its own random token; everything else must match. */
function withoutTokens(text: string | null): string | null {
  return (
    text?.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, 'TOKEN') ?? null
  )
}

async function recoverWithFailingReads(failure: Error) {
  const host = interruptedHost()
  transport.readFailure = failure
  const result = await recoverInterruptedOrcadActivation(slot)
  const reads = host.commands.filter(isReadinessRead).length
  return {
    result: { ...result, ...('reason' in result ? { reason: 'reason' } : {}) },
    reads,
    elapsedMs: now - START,
    host: {
      journal: withoutTokens(host.journal),
      fence: host.fence,
      record: host.record,
      alive: [...host.alive],
      commandsBesidesReads: host.commands
        .filter((command) => !isReadinessRead(command))
        .map(withoutTokens)
    }
  }
}

describe('recovery whose relaunch readiness reads are refused', () => {
  it('ends at the first read and leaves the host as the run to the startup deadline did', async () => {
    const early = await recoverWithFailingReads(new TransportRefusedError('isn’t running'))
    now = START
    vi.setSystemTime(now)
    // The old path: every read failed the same way until the deadline.
    const deadline = await recoverWithFailingReads(new Error('isn’t running'))
    expect(early.reads).toBe(1)
    expect(early.elapsedMs).toBe(0)
    expect(deadline.reads).toBeGreaterThan(100)
    expect(deadline.elapsedMs).toBeGreaterThanOrEqual(180_000)
    expect(early.result).toEqual(deadline.result)
    expect(early.result).toMatchObject({ outcome: 'refused', verdict: 'unverifiable' })
    expect(early.host).toEqual(deadline.host)
    // The journal and the fence stay, so the next user connect recovers the same way.
    expect(early.host.journal).not.toBeNull()
    expect(early.host.fence).toBe(true)
  })
})
