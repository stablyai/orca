import { afterEach, expect, it, vi } from 'vitest'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  BUILD_HASH,
  FakeOrcadHost,
  isReadinessRead,
  NEW,
  OLD
} from '../activation/orcad-activation-host-test-harness'
import { CURRENT_ORCAD_DAEMON_PROTOCOL } from '../activation/orcad-daemon-protocol-crossing'
import { parseOrcadActivationTransaction } from '../activation/orcad-activation-transaction'
import { recoverInterruptedOrcadActivation } from '../activation/orcad-activation-recovery'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import { decommissionRemoteOrcad } from './orcad-remote-decommission'
import { rollbackOrcad } from './orcad-remote-rollback'
import { RemoteInstallLockBusyError } from './remote-install-lock'
import type * as InstallLockModule from './remote-install-lock'
import type { OrcadHostTransport } from './orcad-host-transport'
import { TerminalUpdateAdmission } from '../../runtime/terminal/stop/terminal-update-admission'

const transport = vi.hoisted(
  (): { host: FakeOrcadHost | null; exec: ((command: string) => string) | null } => ({
    host: null,
    exec: null
  })
)
vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => ({
  ...(await original<typeof ExecCommandModule>()),
  execCommand: async (_conn: unknown, command: string) => transport.exec?.(command)
}))
vi.mock('./remote-install-lock', async (original) => ({
  ...(await original<typeof InstallLockModule>()),
  acquireInstallLock: async (...args: Parameters<typeof InstallLockModule.acquireInstallLock>) => {
    if (!transport.host?.acquireFence(args[3])) {
      throw new RemoteInstallLockBusyError(args[1], 0)
    }
  }
}))

const idle = {
  liveSessions: 0,
  startedSinceActivation: 0,
  daemonProtocolVersion: 3,
  chatSessions: 0
}
const slot = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the simulated SSH boundary handles all commands.
  conn: {} as OrcadHostTransport,
  host: getRemoteHostPlatform('linux-x64'),
  remoteHome: '/home/u',
  nodePath: '/usr/bin/node',
  userDataDir: '/home/u/.orca',
  bindHost: '127.0.0.1',
  port: 7777
}

function fakeDeployment(onIntent: () => void, host = FakeOrcadHost.deployedOld(), modern = true) {
  const phases: string[] = []
  transport.host = host
  transport.exec = (command) => {
    const recordWrite = /printf %s '([\s\S]+)' > '[^']+' && mv -f '[^']+' '([^']+)'$/u.exec(command)
    if (recordWrite?.[1] && recordWrite[2]) {
      const [, json, path] = recordWrite
      host.write(path, json)
      if (path.endsWith('transaction.json')) {
        const result = parseOrcadActivationTransaction(json)
        if (result.state === 'ok') {
          phases.push(result.transaction.phase)
          if (
            result.transaction.phase === 'stop-dispatched' ||
            (result.transaction.operation === 'rollback' && result.transaction.stopRequest)
          ) {
            onIntent()
          }
        }
      }
      return ''
    }
    const result = host.exec(command)
    // Match both the initial and the recovery readiness read under the activation fence.
    return modern && isReadinessRead(command.replace(/^.*?\}; /u, '')) && result
      ? result.replace('"stopRequests":1', '"stopRequests":1,"fencedManagedStop":true')
      : result
  }
  return { host, phases }
}

afterEach(() => {
  transport.host = null
  transport.exec = null
})

it('refuses a replacement runtime before acquiring admission or dispatching', async () => {
  const { host, phases } = fakeDeployment(() => {})
  const record = await readOrcadActivationRecord(slot)
  await expect(
    decommissionRemoteOrcad({
      ...slot,
      record,
      census: idle,
      expectedRuntimeId: 'replaced-serving-runtime',
      requireFencedStop: true,
      fencedCensus: async () => {
        throw new Error('A replacement runtime must stay untouched')
      }
    })
  ).resolves.toMatchObject({
    outcome: 'refused',
    code: 'orcad_wsl_host_serving_instance_unproven'
  })
  expect(phases).toEqual([])
  expect(host.alive.has(OLD)).toBe(true)
})

it('restores prepared intent after a stale journal write and releases only its admission fence', async () => {
  let now = 0
  const { host, phases } = fakeDeployment(() => {
    now = 60_001
  })
  const admission = new TerminalUpdateAdmission(
    async () => [],
    () => now
  )
  const record = await readOrcadActivationRecord(slot)
  let transactionId: string | undefined

  const stop = await decommissionRemoteOrcad({
    ...slot,
    record,
    census: idle,
    now: () => new Date(now),
    fencedCensus: async ({ closeAdmissionForMs, admissionFenceId }) => {
      if (closeAdmissionForMs === 0) {
        // Another client closed admission after ours expired during the write.
        expect(admission.close(5_000, 'successor')).toBe(65_001)
        expect(admissionFenceId).toBe(transactionId)
      } else {
        transactionId = admissionFenceId
      }
      return {
        ...idle,
        admissionClosedUntil: admission.close(closeAdmissionForMs ?? 0, admissionFenceId)
      }
    }
  })

  expect(stop).toMatchObject({ outcome: 'refused', code: 'orcad_decommission_census_stale' })
  expect(phases).toEqual(['prepared', 'stop-dispatched', 'prepared'])
  expect(host.activeVersion()).toBe(OLD)
  expect(host.alive.has(OLD)).toBe(true)
  expect(admission.ownsFence('successor', 65_001)).toBe(true)
})

it.each([false, true])(
  'recovers an interrupted fenced journal with host claim %s',
  async (claimed) => {
    let crash = true
    const { host } = fakeDeployment(() => {
      if (crash) {
        throw Object.assign(new Error('SSH disconnected after writing stop intent'), {
          sshChannelCloseConfirmed: false
        })
      }
    })
    const record = await readOrcadActivationRecord(slot)
    await expect(
      decommissionRemoteOrcad({
        ...slot,
        record,
        census: idle,
        fencedCensus: async () => ({ ...idle, admissionClosedUntil: 60_000 }),
        now: () => new Date(0)
      })
    ).rejects.toThrow('SSH disconnected after writing stop intent')

    const journal = parseOrcadActivationTransaction(host.journal)
    if (
      journal.state !== 'ok' ||
      journal.transaction.operation !== 'decommission' ||
      !journal.transaction.request
    ) {
      throw new Error('A stop intent must survive the SSH disconnect')
    }
    expect(journal.transaction.request).toMatchObject({
      schemaVersion: 2,
      admissionDeadline: 60_000
    })
    if (claimed) {
      host.dispatched.add(journal.transaction.transactionId)
    }
    crash = false
    const recovered = await recoverInterruptedOrcadActivation(slot)
    expect(recovered).toMatchObject({ outcome: 'recovered', activeVersion: claimed ? null : OLD })
    expect(host.alive.has(OLD)).toBe(!claimed)
    expect(host.activeVersion()).toBe(claimed ? null : OLD)
    expect(host.journal).toBeNull()
  }
)

const rollbackOptions = {
  ...slot,
  record: FakeOrcadHost.newRecord(),
  targetBuildHash: BUILD_HASH,
  targetDaemonProtocol: CURRENT_ORCAD_DAEMON_PROTOCOL,
  now: () => new Date(2_000)
}

it.each([
  [1, 0, 62_000, 'orcad_rollback_chats_running'],
  [0, 1, 62_000, 'orcad_rollback_chats_running'],
  [0, null, 62_000, 'orcad_rollback_census_unavailable'],
  [0, 0, undefined, 'orcad_rollback_census_unavailable']
])(
  'leaves a modern incumbent and its state serving when chat proof fails (%s, %s, %s)',
  async (initial, final, deadline, code) => {
    const { host, phases } = fakeDeployment(() => {}, FakeOrcadHost.activatedNew())
    const before = host.data
    let recounted: string | undefined
    let released: string | undefined
    await expect(
      rollbackOrcad({
        ...rollbackOptions,
        census: { ...idle, chatSessions: initial },
        recountCensus: async (id) => {
          recounted = id
          return { ...idle, chatSessions: final, admissionClosedUntil: deadline }
        },
        releaseIncumbentAdmission: async (id) => {
          released = id
        }
      })
    ).resolves.toMatchObject({ outcome: 'refused', code })
    expect(recounted).toEqual(initial === 0 ? expect.any(String) : undefined)
    expect(released).toBe(recounted)
    expect(phases).toEqual([])
    expect(host.commands.some((command) => command.includes('--complete-managed-stop'))).toBe(false)
    expect(host.data).toBe(before)
    expect(host.activeVersion()).toBe(NEW)
    expect([...host.alive]).toEqual([NEW])
  }
)

it.each([false, true])(
  'recovers a fenced rollback intent after an interrupted write, with host claim %s',
  async (claimed) => {
    let interrupted = true
    const { host } = fakeDeployment(() => {
      if (interrupted) {
        throw Object.assign(new Error('SSH disconnected after writing rollback intent'), {
          sshChannelCloseConfirmed: false
        })
      }
    }, FakeOrcadHost.activatedNew())
    const before = host.data
    let fenceId: string | undefined
    await expect(
      rollbackOrcad({
        ...rollbackOptions,
        census: idle,
        recountCensus: async (id) => {
          fenceId = id
          return { ...idle, admissionClosedUntil: 62_000 }
        },
        releaseIncumbentAdmission: async () => {}
      })
    ).rejects.toThrow('SSH disconnected after writing rollback intent')
    const journal = parseOrcadActivationTransaction(host.journal)
    if (journal.state !== 'ok' || journal.transaction.operation !== 'rollback') {
      throw new Error('The prepared rollback intent must survive the interrupted write')
    }
    expect(journal.transaction.stopRequest).toMatchObject({
      schemaVersion: 2,
      transactionId: fenceId,
      admissionDeadline: 62_000
    })
    if (claimed) {
      host.dispatched.add(journal.transaction.transactionId)
    }
    interrupted = false
    await expect(recoverInterruptedOrcadActivation(slot)).resolves.toMatchObject({
      outcome: 'recovered',
      activeVersion: NEW
    })
    const stopCommands = host.commands.filter((command) => command.includes('-managed-stop '))
    expect(
      stopCommands.map((command) => /--(cancel|complete)-managed-stop/u.exec(command)?.[1])
    ).toEqual(claimed ? ['cancel', 'complete'] : ['cancel'])
    expect(host.data).toBe(before)
    expect(host.activeVersion()).toBe(NEW)
    expect([...host.alive]).toEqual([NEW])
    expect(host.journal).toBeNull()
    expect(host.fence).toBe(false)
  }
)

it('still rolls back an older managed-stop host with a schema v1 request and an absent chat count', async () => {
  const { host } = fakeDeployment(() => {}, FakeOrcadHost.activatedNew(), false)
  const legacyCensus = { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: 3 }
  await expect(
    rollbackOrcad({
      ...rollbackOptions,
      census: legacyCensus,
      recountCensus: async (id) => {
        expect(id).toBeUndefined()
        return legacyCensus
      },
      releaseIncumbentAdmission: async () => {}
    })
  ).resolves.toMatchObject({ outcome: 'rolled-back', target: OLD })
  expect(host.commands.find((command) => command.includes('--complete-managed-stop'))).toContain(
    '"schemaVersion":1'
  )
  expect(host.activeVersion()).toBe(OLD)
  expect(host.isReadableBy(OLD)).toBe(true)
})
