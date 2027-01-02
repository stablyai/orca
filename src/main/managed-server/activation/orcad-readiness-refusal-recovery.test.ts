// Recovery whose relaunch's readiness wait ends early on a refused transport must leave the host as
// the old run to the startup deadline did: same answer, journal and fence, and no other command.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type * as InstallLockModule from '../install/install-lock/remote-install-lock'
import { RemoteInstallLockBusyError } from '../install/install-lock/remote-install-lock'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { FakeOrcadHost, NEW, OLD } from './orcad-activation-host-test-harness'
import { noteOrcadFailedStart, readOrcadHeldBuild } from './orcad-failed-starts'
import { finishAnsweringOrcadUpdate } from './orcad-answering-update-finish'
import { recoverInterruptedOrcadActivation } from './orcad-activation-recovery'
import { serializeOrcadActivationTransaction } from './orcad-activation-transaction'
import {
  createOrcadActivationTransaction,
  withOrcadActivationIncumbentStopped,
  withOrcadActivationSnapshot,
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
    const recordWrite =
      /printf %s '([\s\S]+)' > '[^']+' && \{ .+ mv -f '[^']+' '([^']+)'; \}$/u.exec(command)
    if (recordWrite?.[1] && recordWrite[2]) {
      transport.host?.write(recordWrite[2], recordWrite[1])
      return ''
    }
    return transport.host?.exec(command)
  }
}))
vi.mock('../install/install-lock/remote-install-lock', async (original) => ({
  ...(await original<typeof InstallLockModule>()),
  acquireInstallLock: async (...args: Parameters<typeof InstallLockModule.acquireInstallLock>) => {
    if (!transport.host?.acquireFence(args[3])) {
      throw new RemoteInstallLockBusyError(args[1], 0)
    }
  }
}))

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

const HUNG = '0.2.0+bb01bb01bb01'
const fallback = {
  schemaVersion: 1,
  pairs: [{ bun: HUNG, node: '0.2.0+cc01cc01cc01', bunRuntime: '1.5.0' }],
  crashes: [],
  failed: null
}

/** The app died after starting HUNG, with OLD already stopped. */
function interruptedStart(launchedAgo = 999): FakeOrcadHost {
  const host = FakeOrcadHost.deployedOld()
  const at = new Date(START - launchedAgo * 1000)
  const transaction = createOrcadActivationTransaction({
    transactionId: '8410e076-1e4d-4010-ac88-a366563df21d',
    candidateVersion: HUNG,
    appVersion: '1.4.0',
    recordBefore: withActivatedVersion(emptyOrcadActivationRecord(), OLD, null, new Date(0)),
    snapshotDirName: 'pre-0.2.0+bb01-1000',
    now: at
  })
  host.alive.clear()
  host.alive.add(HUNG)
  host.pidFiles.add(HUNG)
  host.hung.add(HUNG)
  host.snapshots.set('pre-0.2.0+bb01-1000', host.data)
  host.fence = true
  host.journal = serializeOrcadActivationTransaction(
    withOrcadActivationSnapshot(
      withOrcadActivationIncumbentStopped(transaction, at),
      'captured',
      at
    )
  )
  transport.host = host
  return host
}

it.each([
  { age: 400, observed: 45_000 },
  { age: 100, observed: 95_000 },
  // The host's clock was set forward.
  { age: 400, launchedAgo: 100, observed: 95_000 },
  { age: null, observed: 180_000 }
])(
  'ends a hung start of age $age on the old server after its wait',
  async ({ age, launchedAgo, observed }) => {
    const host = interruptedStart(launchedAgo)
    host.processAge = age
    host.runtimeFallback = JSON.stringify(fallback)
    expect(await recoverInterruptedOrcadActivation(slot)).toMatchObject({
      outcome: 'recovered',
      resolution: 'restored-incumbent',
      activeVersion: OLD
    })
    expect(now - START).toBe(observed)
    expect([...host.alive]).toEqual([OLD])
    expect(JSON.parse(host.runtimeFallback ?? '')).toMatchObject({ failed: { bun: HUNG } })
    expect(host.failedStarts).toBeNull()
    expect(host.fence).toBe(false)
  }
)

it('keeps a slow start that becomes ready during the wait', async () => {
  const host = interruptedStart()
  host.processAge = 100
  const ready = slot.sleep
  const recovered = await recoverInterruptedOrcadActivation({
    ...slot,
    sleep: async (ms) => {
      await ready(ms)
      if (now - START >= 60_000) {
        host.hung.clear()
      }
    }
  })
  expect(recovered).toMatchObject({ resolution: 'committed', activeVersion: HUNG })
  expect([...host.alive]).toEqual([HUNG])
})

it('finishes an answering update without stopping or starting a server', async () => {
  const host = interruptedStart()
  host.hung.clear()
  expect(await finishAnsweringOrcadUpdate(slot)).toBe(true)
  expect(host.activeVersion()).toBe(HUNG)
  expect([host.journal, host.fence]).toEqual([null, false])
  expect([...host.alive]).toEqual([HUNG])
  expect(host.commands.filter((command) => /kill -(TERM|KILL)|nohup/u.test(command))).toEqual([])
})

it.each([
  ['another desktop holds the lock', (host: FakeOrcadHost) => (host.fenceFresh = true)],
  ['the new server is not ready', (host: FakeOrcadHost) => host.hung.add(HUNG)],
  ['the old server still runs', (host: FakeOrcadHost) => host.alive.add(OLD)],
  [
    'the new server stopped before the lock was taken',
    (host: FakeOrcadHost) => {
      const acquire = host.acquireFence.bind(host)
      host.acquireFence = (options) => {
        host.alive.clear()
        return acquire(options)
      }
    }
  ]
])('leaves an unfinished update alone when %s', async (_name, arrange) => {
  const host = interruptedStart()
  host.hung.clear()
  arrange(host)
  expect(await finishAnsweringOrcadUpdate(slot)).toBe(false)
  expect([host.activeVersion(), host.fence]).toEqual([OLD, true])
  expect(host.journal).toContain('snapshot-captured')
})

it('still finishes after the link drops at any step of finishing', async () => {
  const arrange = (): FakeOrcadHost => {
    const host = interruptedStart()
    host.hung.clear()
    return host
  }
  const whole = arrange()
  await finishAnsweringOrcadUpdate(slot)
  expect(whole.mutations).toBeGreaterThan(2)
  for (let step = 1; step <= whole.mutations; step += 1) {
    for (const mode of ['before', 'after'] as const) {
      const host = arrange()
      host.crashAt = step
      host.crashMode = mode
      await finishAnsweringOrcadUpdate(slot).catch(() => {})
      // The journal goes only once the record names the new server.
      expect(host.journal !== null || host.activeVersion() === HUNG).toBe(true)
      host.fenceFresh = false
      await finishAnsweringOrcadUpdate(slot)
      expect([host.activeVersion(), host.journal, host.fence, ...host.alive]).toEqual([
        HUNG,
        null,
        false,
        HUNG
      ])
    }
  }
})

it('holds a Node build back after two updates it never became ready in, and keeps an older rollback mark', async () => {
  const older = '0.1.9+dd01dd01dd01'
  const first = interruptedStart()
  first.processAge = 400
  first.record = JSON.stringify({ ...JSON.parse(first.record ?? ''), rolledBackFrom: older })
  await recoverInterruptedOrcadActivation(slot)
  expect(JSON.parse(first.failedStarts ?? '')).toMatchObject({ build: HUNG, count: 1 })
  // An update already counted is not counted again.
  const [transactionId, reason] = ['8410e076-1e4d-4010-ac88-a366563df21d', 'never ready']
  await noteOrcadFailedStart(slot, { transactionId, build: HUNG, reason })
  expect(await readOrcadHeldBuild(slot, HUNG)).toBeNull()
  expect(JSON.parse(first.record ?? '')).toMatchObject({ active: OLD, rolledBackFrom: older })

  await noteOrcadFailedStart(slot, { transactionId: 'second', build: HUNG, reason })
  expect(await readOrcadHeldBuild(slot, HUNG)).toEqual({ held: 'start-failed', reason })
  expect(await readOrcadHeldBuild(slot, older)).toEqual({ held: 'rolled-back' })
  expect(JSON.parse(first.record ?? '')).toMatchObject({ active: OLD, rolledBackFrom: HUNG })

  await noteOrcadFailedStart(slot, { transactionId: 'third', build: NEW, reason })
  expect(await readOrcadHeldBuild(slot, NEW)).toBeNull()
  expect(await readOrcadHeldBuild(slot, HUNG)).toEqual({ held: 'rolled-back' })
})
