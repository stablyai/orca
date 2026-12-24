import { beforeEach, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../../../../daemon/transport/client/daemon-client'
import type { AgentSessionRunPlacement } from '../../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { ProviderRelayRunRecord } from '../../../../provider-relay/provider-relay-run-liveness'
import type * as AppProviderRelays from '../../../../provider-relay/app-provider-relays'
import type * as ProviderRelayRunVerdicts from '../../../../provider-relay/provider-relay-run-verdicts'
import type * as ProviderRelayOwnership from '../../../../provider-relay/provider-relay-ownership'
import { readProcessStartTimeMs } from '../../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import {
  SESSION,
  daemon,
  exitedPid,
  identity,
  liveAgent,
  relay
} from './provider-relay-kept-run.test-fixture'

beforeEach(() => {
  vi.restoreAllMocks()
})

type RelayedPlacement = Extract<AgentSessionRunPlacement, { kind: 'relayed' }>
type EvictedRelayedRunRecord = ProviderRelayRunRecord & { lastRunPlacement: RelayedPlacement }

async function evictedRelayedRecord(daemonInfo: {
  pid: number
  startedAtMs: number
}): Promise<EvictedRelayedRunRecord> {
  const { commitAgentSessionProcessIdentity } =
    await import('../../../../runtime/agent-session/ownership/agent-session-lease-transitions')
  const { releaseAgentSessionOwnerAfterSurfaceClose } =
    await import('../../../../runtime/agent-session/ownership/agent-session-surface-release-transition')
  const committed = commitAgentSessionProcessIdentity({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: commit reads only sessionId/provider/location/lease fields
    record: {
      sessionId: SESSION,
      provider: 'codex',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'w',
        workspaceKind: 'folder'
      },
      providerHandleChain: [],
      lease: {
        sessionId: SESSION,
        runtimeKind: 'native',
        runtimeFence: 3,
        handoffStage: 'new-owner-proving',
        provenHandleLinkId: null,
        ownerProcess: null,
        reservedSpawnToken: 'kept-agent-token',
        leaseDeadlineAt: 10,
        lastRenewedAt: 1,
        handoffOperationId: null,
        claimKeyId: 'k1',
        claimStatus: 'reserved',
        unreconciled: false,
        deathEvidence: null
      }
    } as never,
    sessionId: SESSION,
    fence: 3,
    process: identity(exitedPid()),
    placement: {
      kind: 'relayed',
      relayId: 'r-evicted',
      daemon: { instance: 'daemon-start-alive', ...daemonInfo }
    },
    now: 2
  })
  const released = releaseAgentSessionOwnerAfterSurfaceClose({
    record: {
      ...committed,
      lease: { ...committed.lease, claimStatus: 'live' as const, handoffStage: null }
    },
    expectedFence: 3,
    now: 3,
    evictedIdle: true
  })
  if (released.lastRunPlacement?.kind !== 'relayed') {
    throw new Error('expected relayed placement after idle eviction')
  }
  return {
    ...released,
    lastRunPlacement: released.lastRunPlacement,
    ownerObservation: {
      ownerProcess: committed.lease.ownerProcess,
      deathEvidence: committed.lease.deathEvidence
    }
  }
}

async function withLiveDaemonEnv(
  run: (ctx: {
    evicted: EvictedRelayedRunRecord
    unstamped: EvictedRelayedRunRecord
    otherDaemon: DaemonClient
    ownDaemon: DaemonClient
    relays: typeof AppProviderRelays
    verdicts: typeof ProviderRelayRunVerdicts
    ownership: typeof ProviderRelayOwnership
  }) => Promise<void>
): Promise<void> {
  const { pid: liveDaemonPid, agent: liveDaemon } = liveAgent()
  try {
    const startedAtMs = await readProcessStartTimeMs(liveDaemonPid)
    expect(startedAtMs).not.toBeNull()
    const evicted = await evictedRelayedRecord({ pid: liveDaemonPid, startedAtMs: startedAtMs! })
    const unstamped: EvictedRelayedRunRecord = {
      ...evicted,
      lastRunPlacement: { ...evicted.lastRunPlacement, rootExited: undefined }
    }
    vi.resetModules()
    const relays = await import('../../../../provider-relay/app-provider-relays')
    const verdicts = await import('../../../../provider-relay/provider-relay-run-verdicts')
    const ownership = await import('../../../../provider-relay/provider-relay-ownership')
    const stopTracking = ownership.trackManagedProviderRelayOwnership()
    try {
      relays.registerReattachableProviderRelayAgent('codex-test', { provider: 'codex' })
      await run({
        evicted,
        unstamped,
        otherDaemon: daemon('daemon-start-b', () => []),
        ownDaemon: daemon('daemon-start-alive', () => []),
        relays,
        verdicts,
        ownership
      })
    } finally {
      stopTracking()
    }
  } finally {
    liveDaemon.kill('SIGKILL')
  }
}

it.skipIf(process.platform === 'win32')(
  'overlapping non-observe asks on an evicted run both settle gone and release observation-only ownership',
  async () => {
    await withLiveDaemonEnv(async ({ evicted, otherDaemon, relays, ownership }) => {
      let calls = 0
      let releaseSecond: (() => void) | null = null
      relays.installProviderRelayRoute({
        current: async () => otherDaemon,
        all: async () => {
          calls += 1
          if (calls === 2) {
            await new Promise<void>((resolve) => {
              releaseSecond = resolve
            })
          }
          return [otherDaemon]
        },
        appVersion: '1.4.304',
        idleStopMs: () => null
      })

      const first = relays.providerRelayRunLiveness(evicted, { fresh: true })
      const second = relays.providerRelayRunLiveness(evicted, { fresh: true })
      expect(await first).toBe('gone')
      releaseSecond!()
      expect(await second).toBe('gone')
      expect(ownership.providerRelayStartsCovered(new Set())).toBe(true)
    })
  }
)

it.skipIf(process.platform === 'win32')(
  'delete refuses non-tree-close-proven sibling gone while daemon lives, and succeeds when daemon is dead',
  async () => {
    await withLiveDaemonEnv(async ({ evicted, otherDaemon, relays, ownership }) => {
      const installStaggered = () => {
        let calls = 0
        let release: (() => void) | null = null
        relays.installProviderRelayRoute({
          current: async () => otherDaemon,
          all: async () => {
            calls += 1
            if (calls === 2) {
              await new Promise<void>((resolve) => {
                release = resolve
              })
            }
            return [otherDaemon]
          },
          appVersion: '1.4.304',
          idleStopMs: () => null
        })
        return () => release!()
      }

      const releaseLive = installStaggered()
      const nonDelete = relays.providerRelayRunLiveness(evicted, { fresh: true })
      const deleteAsk = relays.providerRelayRunLiveness(evicted, {
        fresh: true,
        requireTreeCloseProof: true
      })
      expect(await nonDelete).toBe('gone')
      releaseLive()
      expect(await deleteAsk).toBe('unknown')
      ownership.settleProviderRelay('daemon-start-alive', 'r-evicted')

      const deadDaemonEvicted: EvictedRelayedRunRecord = {
        ...evicted,
        lastRunPlacement: {
          ...evicted.lastRunPlacement,
          daemon: { instance: 'daemon-start-dead', pid: exitedPid(), startedAtMs: 1 }
        }
      }
      const releaseDead = installStaggered()
      const nonDeleteDead = relays.providerRelayRunLiveness(deadDaemonEvicted, { fresh: true })
      const deleteDead = relays.providerRelayRunLiveness(deadDaemonEvicted, {
        fresh: true,
        requireTreeCloseProof: true
      })
      expect(await nonDeleteDead).toBe('gone')
      releaseDead()
      expect(await deleteDead).toBe('gone')
      expect(ownership.providerRelayStartsCovered(new Set())).toBe(true)
    })
  }
)

it.skipIf(process.platform === 'win32')(
  'concurrent adoption honors runFence, freshness, non-merging proof tiers, and keptFloor',
  async () => {
    await withLiveDaemonEnv(
      async ({ evicted, unstamped, otherDaemon, ownDaemon, relays, verdicts, ownership }) => {
        const installSplit = () => {
          let calls = 0
          let releaseFirst: (() => void) | null = null
          relays.installProviderRelayRoute({
            current: async () => ownDaemon,
            all: async () => {
              calls += 1
              if (calls === 1) {
                await new Promise<void>((resolve) => {
                  releaseFirst = resolve
                })
                return [otherDaemon]
              }
              return [ownDaemon]
            },
            appVersion: '1.4.304',
            idleStopMs: () => null
          })
          return () => releaseFirst!()
        }

        // Fresh ask adopts a sibling fresh daemon-proven gone and settles ownership.
        const releaseAdopt = installSplit()
        const flakeyFirst = relays.providerRelayRunLiveness(unstamped, { fresh: true })
        const flakeySecond = relays.providerRelayRunLiveness(unstamped, { fresh: true })
        expect(await flakeySecond).toBe('gone')
        releaseAdopt()
        expect(await flakeyFirst).toBe('gone')
        expect(ownership.providerRelayStartsCovered(new Set())).toBe(true)

        // Mid-flight forgetProviderRelayRunVerdict bumps runFence and blocks adoption.
        const releaseFenced = installSplit()
        const fencedFirst = relays.providerRelayRunLiveness(unstamped, { fresh: true })
        const fencedSecond = relays.providerRelayRunLiveness(unstamped, { fresh: true })
        expect(await fencedSecond).toBe('gone')
        verdicts.forgetProviderRelayRunVerdict(SESSION)
        releaseFenced()
        expect(await fencedFirst).toBe('unknown')

        // A fresh: true ask never adopts a non-fresh cached daemon-absent proof.
        const releaseFresh = installSplit()
        const freshAsk = relays.providerRelayRunLiveness(unstamped, { fresh: true })
        const cachedAsk = relays.providerRelayRunLiveness(unstamped, { fresh: false })
        expect(await cachedAsk).toBe('gone')
        releaseFresh()
        expect(await freshAsk).toBe('unknown')

        // A cached daemon-absent proof plus a fresh agent-gone proof never combine to satisfy fresh delete.
        let comboCalls = 0
        let releaseComboDelete: (() => void) | null = null
        relays.installProviderRelayRoute({
          current: async () => ownDaemon,
          all: async () => {
            comboCalls += 1
            if (comboCalls === 1) {
              await new Promise<void>((resolve) => {
                releaseComboDelete = resolve
              })
              return [otherDaemon]
            }
            return comboCalls === 2 ? [ownDaemon] : [otherDaemon]
          },
          appVersion: '1.4.304',
          idleStopMs: () => null
        })
        const comboDelete = relays.providerRelayRunLiveness(evicted, {
          fresh: true,
          requireTreeCloseProof: true
        })
        const comboCached = relays.providerRelayRunLiveness(evicted, { fresh: false })
        const comboAgentGone = relays.providerRelayRunLiveness(evicted, { fresh: true })
        expect(await comboCached).toBe('gone')
        expect(await comboAgentGone).toBe('gone')
        releaseComboDelete!()
        expect(await comboDelete).toBe('unknown')
        ownership.settleProviderRelay('daemon-start-alive', 'r-evicted')

        // An older ask stops probing after a newer kept verdict and never overwrites kept.
        let keptCalls = 0
        let releaseOldAsk: (() => void) | null = null
        let releaseThirdAsk: (() => void) | null = null
        const keptDaemon = daemon('daemon-start-alive', () => [relay('r-evicted')])
        relays.installProviderRelayRoute({
          current: async () => keptDaemon,
          all: async () => {
            keptCalls += 1
            if (keptCalls === 1) {
              await new Promise<void>((resolve) => {
                releaseOldAsk = resolve
              })
              return [otherDaemon]
            }
            if (keptCalls === 2) {
              return [keptDaemon]
            }
            await new Promise<void>((resolve) => {
              releaseThirdAsk = resolve
            })
            return [otherDaemon]
          },
          appVersion: '1.4.304',
          idleStopMs: () => null
        })
        const olderAsk = relays.providerRelayRunLiveness(evicted, { fresh: true })
        const newerKept = relays.providerRelayRunLiveness(evicted, { fresh: true })
        const laterMiss = relays.providerRelayRunLiveness(unstamped, { fresh: true })
        expect(await newerKept).toBe('kept')
        releaseOldAsk!()
        expect(await olderAsk).toBe('unknown')
        releaseThirdAsk!()
        expect(await laterMiss).toBe('unknown')
        expect(relays.keptProviderRelay(SESSION)?.info.relayId).toBe('r-evicted')

        // A fenced kept verdict never erases an earlier gone proof, and a late matching gone clears unknownRuns.
        verdicts.forgetProviderRelayRunVerdict(SESSION)
        const proof = {
          instance: 'daemon-start-alive',
          relayId: 'r-evicted',
          fresh: true,
          treeCloseProven: true,
          retention: 'observation' as const
        }
        const askA = verdicts.beginProviderRelayRunAsk(SESSION)
        const askB = verdicts.beginProviderRelayRunAsk(SESSION)
        const askC = verdicts.beginProviderRelayRunAsk(SESSION)
        verdicts.noteProviderRelayRunVerdict(SESSION, askA, 'gone', proof)
        verdicts.noteProviderRelayRunVerdict(SESSION, askB, 'kept')
        expect(
          verdicts.providerRelayRunAskProvenGone(
            SESSION,
            askC,
            'daemon-start-alive',
            'r-evicted',
            true,
            true
          )
        ).toEqual(proof)
        verdicts.noteProviderRelayRunVerdict(SESSION, askC, 'gone', proof)

        const req = {
          instance: 'daemon-start-alive',
          relayId: 'r-evicted',
          requireTreeCloseProof: false,
          requireFresh: true
        }
        const lateA = verdicts.beginProviderRelayRunAsk(SESSION)
        const lateB = verdicts.beginProviderRelayRunAsk(SESSION)
        verdicts.noteProviderRelayRunVerdict(SESSION, lateB, 'unknown', undefined, req)
        expect(verdicts.providerRelayRunUnknown(SESSION)).toBe(true)
        verdicts.noteProviderRelayRunVerdict(SESSION, lateA, 'gone', proof)
        expect(verdicts.providerRelayRunUnknown(SESSION)).toBe(false)
      }
    )
  }
)

it('logs KeptProviderRelayUnreachableError reason codes in trace errorCause without duplicating standalone codes', async () => {
  vi.resetModules()
  const { createStructuredAgentSessionLogger } = await import('../structured-agent-session-logger')
  const { setActiveSink } = await import('../../../../observability/tracer')
  const { KeptProviderRelayUnreachableError } =
    await import('../../../../provider-relay/provider-relay-kept-rebind')
  const { AgentSessionAcquisitionExitProvenError } =
    await import('../../acquisition/structured-agent-session-acquisition-errors')

  const errorCauses: unknown[] = []
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  setActiveSink({
    push(record) {
      if (typeof record !== 'object' || record === null || !('attributes' in record)) {
        return
      }
      const { attributes } = record
      if (typeof attributes === 'object' && attributes !== null && 'errorCause' in attributes) {
        errorCauses.push(attributes.errorCause)
      }
    },
    flush() {},
    close() {}
  })
  try {
    const logger = createStructuredAgentSessionLogger()
    logger.warn('starting the provider failed', {
      scope: 'provider-start',
      sessionId: `${SESSION}-unreachable`,
      error: new AgentSessionAcquisitionExitProvenError(
        new KeptProviderRelayUnreachableError(SESSION, 'unreachable')
      )
    })
    logger.warn('starting the provider failed', {
      scope: 'provider-start',
      sessionId: `${SESSION}-held`,
      error: new AgentSessionAcquisitionExitProvenError(
        new KeptProviderRelayUnreachableError(SESSION, 'held-by-other')
      )
    })
    const enoent = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
    logger.warn('starting the provider failed', {
      scope: 'provider-start',
      sessionId: `${SESSION}-enoent`,
      error: new AgentSessionAcquisitionExitProvenError(enoent)
    })
  } finally {
    setActiveSink(null)
    warnSpy.mockRestore()
  }

  expect(errorCauses).toEqual([
    ['KeptProviderRelayUnreachableError: agent_kept_running_unreachable [unreachable]'],
    ['KeptProviderRelayUnreachableError: agent_kept_running_unreachable [held-by-other]'],
    ['Error: ENOENT: no such file']
  ])
})
