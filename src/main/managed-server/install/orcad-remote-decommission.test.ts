import { describe, expect, it, vi } from 'vitest'
import type { OrcadActivationRecord } from '../activation/orcad-activation-record'
import type { OrcadDecommissionTransaction } from '../lifecycle/orcad-decommission-transaction'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'

const { writtenTransactions, settleStop } = vi.hoisted(() => {
  const written: OrcadDecommissionTransaction[] = []
  return {
    writtenTransactions: written,
    settleStop: vi.fn(async () => ({ state: 'exited' as const, retirement: 'live' as const }))
  }
})

let currentTimeMs = 0

vi.mock('../activation/orcad-activation-lock', () => ({
  withOrcadActivationLock: async <T>(
    _options: unknown,
    run: (control: {
      retainOnError: () => void
      retain: () => void
      recovered: () => void
    }) => Promise<T>
  ) => run({ retainOnError: () => {}, retain: () => {}, recovered: () => {} })
}))

vi.mock('../activation/orcad-activation-record-store', () => ({
  readOrcadActivationRecord: async (options: { record: OrcadActivationRecord }) => options.record,
  writeOrcadActivationRecord: vi.fn(async () => {})
}))

vi.mock('../activation/orcad-activation-transaction-store', () => ({
  writeOrcadActivationTransaction: vi.fn(
    async (_options: unknown, transaction: OrcadDecommissionTransaction) => {
      // Simulate a 29s SSH write for the first two writes (prepared + stop-dispatched).
      if (writtenTransactions.length < 2) {
        currentTimeMs += 29_000
      }
      writtenTransactions.push(transaction)
    }
  )
}))

vi.mock('../lifecycle/orcad-managed-remote-stop', () => ({
  readRemoteOrcadManagedStopTarget: async () => ({
    state: 'ready' as const,
    context: {
      version: '1.0.0-test',
      pid: 4242,
      processStartedAt: '2026-12-01T00:00:00.000Z',
      daemonLaunchNonce: 'nonce-1',
      stopRequestPath: '/tmp/stop-request.json',
      retirementRecordPath: '/tmp/retirement.json'
    }
  })
}))

vi.mock('../lifecycle/orcad-decommission-stop', () => ({
  settleOrcadDecommissionStop: settleStop
}))

import { decommissionRemoteOrcad } from './orcad-remote-decommission'

describe('decommissionRemoteOrcad fenced stop expiry', () => {
  it('refuses stop dispatch and restores prepared journal when the admission fence expires during the stop-dispatched journal write', async () => {
    writtenTransactions.length = 0
    settleStop.mockClear()
    currentTimeMs = 0

    const record: OrcadActivationRecord = {
      schemaVersion: 1,
      active: '1.0.0-test',
      previous: null,
      activatedAt: '2026-12-01T00:00:00.000Z',
      snapshot: null
    }
    const emptyCensus: OrcadTerminalCensus = {
      liveSessions: 0,
      startedSinceActivation: 0,
      daemonProtocolVersion: null,
      liveRelays: 0
    }
    const releaseIncumbentAdmission = vi.fn(async () => {})
    const recountCensus = vi.fn(async (): Promise<OrcadTerminalCensus> => {
      // Recount takes 15s; prepared write takes 29s (44s <= 45s stopBy); stop-dispatched write takes 29s (73s > 45s).
      currentTimeMs += 15_000
      return emptyCensus
    })

    const result = await decommissionRemoteOrcad({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SSH connection is unused because lock and store helpers are mocked.
      conn: {} as Parameters<typeof decommissionRemoteOrcad>[0]['conn'],
      host: {
        relayPlatform: 'linux-x64',
        os: 'linux',
        arch: 'x64',
        pathFlavor: 'posix',
        commandDialect: 'posix',
        pathSeparator: '/',
        pathDelimiter: ':'
      },
      remoteHome: '/home/test',
      nodePath: '/usr/bin/node',
      userDataDir: '/home/test/.orca',
      bindHost: '127.0.0.1',
      port: 7000,
      record,
      census: emptyCensus,
      fencedCensus: { recountCensus, releaseIncumbentAdmission },
      now: () => new Date(currentTimeMs)
    })

    expect(result).toMatchObject({
      outcome: 'refused',
      verdict: 'unverifiable',
      code: 'orcad_decommission_stop_withdrawn'
    })
    expect(settleStop).not.toHaveBeenCalled()
    expect(releaseIncumbentAdmission).toHaveBeenCalledTimes(1)
    expect(writtenTransactions.map((tx) => tx.phase)).toEqual([
      'prepared',
      'stop-dispatched',
      'prepared'
    ])
  })
})
