import { afterEach, expect, it, vi } from 'vitest'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  FakeOrcadHost,
  isReadinessRead,
  OLD
} from '../activation/orcad-activation-host-test-harness'
import { parseOrcadActivationTransaction } from '../activation/orcad-activation-transaction'
import { recoverInterruptedOrcadActivation } from '../activation/orcad-activation-recovery'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import { decommissionRemoteOrcad } from './orcad-remote-decommission'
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

function fakeDeployment(onDispatched: () => void) {
  const host = FakeOrcadHost.deployedOld()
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
          if (result.transaction.phase === 'stop-dispatched') {
            onDispatched()
          }
        }
      }
      return ''
    }
    const result = host.exec(command)
    // Match both the initial and the recovery readiness read under the activation fence.
    return isReadinessRead(command.replace(/^.*?\}; /u, '')) && result
      ? result.replace('"stopRequests":1', '"stopRequests":1,"fencedManagedStop":true')
      : result
  }
  return { host, phases }
}

afterEach(() => {
  transport.host = null
  transport.exec = null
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
