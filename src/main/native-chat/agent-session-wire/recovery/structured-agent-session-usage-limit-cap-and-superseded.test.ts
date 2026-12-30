import { describe, expect, it, vi } from 'vitest'
import { holdWslDistroStopped } from '../../../wsl/filesystem/wsl-stopped-distro-hold'
import { usageLimitContinueHostCalls } from './structured-agent-session-usage-limit-goal-resume'
import { sendDueUsageLimitContinues } from './structured-agent-session-usage-limit-send'
import {
  runUsageLimitContinueSweep,
  updateUsageLimitCancel
} from './structured-agent-session-usage-limit-sweep'
import {
  cancelsCut,
  usageLimitCutContinuable
} from './structured-agent-session-usage-limit-disposition'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

const RESET_AT = 1_800_000_000_000

function makeRecord(sessionId: string): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the fields usage-limit recovery reads.
  return {
    sessionId,
    provider: 'claude',
    location: { kind: 'local', workspaceId: 'w1', executionHostId: 'local' }
  } as unknown as AgentSessionRecord
}

function makeTestHarness(opts: {
  records: Map<string, AgentSessionRecord>
  cuts: Map<string, HostUsageLimitCut>
  superseded: Set<string>
  ephemeral?: Set<string>
}) {
  const published: string[] = []
  const deps: UsageLimitContinueDeps = {
    sessions: new Map(),
    readLoadedCut: async (id) => opts.cuts.get(id) ?? null,
    readSavedCut: async (id) => opts.cuts.get(id) ?? null,
    host: {
      logger: { warn: () => {}, error: () => {} },
      launchAccountHome: undefined,
      ...(opts.ephemeral ? { ephemeralSession: (id) => opts.ephemeral!.has(id) } : {}),
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isAccountSwitchingEnabled: () => false,
        subscribe: () => () => {},
        isWorkspaceAsleep: () => false,
        isSupersededRun: (id) => opts.superseded.has(id)
      },
      store: {
        hostId: 'local',
        listVisibleSessionIds: () => [...opts.records.keys()],
        listBackgroundSessionIds: () => [],
        isSessionTabVisible: (id) => opts.records.has(id),
        isSessionInBackground: () => false,
        getRecord: (id) => opts.records.get(id) ?? null,
        cancelUsageLimitContinue: async (id, cut) => {
          const updated = {
            ...(opts.records.get(id) ?? makeRecord(id)),
            usageLimitContinueCancel: cut
          }
          opts.records.set(id, updated)
          return updated
        },
        clearUsageLimitContinueCancel: async (id) => opts.records.get(id) ?? makeRecord(id)
      }
    },
    serialize: async (_id, run) => run(),
    send: async () => {
      throw new Error('Unexpected automatic continue')
    },
    publish: (id) => {
      published.push(id)
    },
    now: () => RESET_AT + 1000
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the cold-cut reads used by sweep and disposition.
  const cold = {
    has: (id: string) => opts.cuts.has(id),
    read: async (id: string) => opts.cuts.get(id) ?? null,
    readForSweep: async (id: string) => opts.cuts.get(id) ?? null
  } as unknown as UsageLimitColdCuts
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the account-hold verdict methods used by sweep and disposition.
  const holds = {
    beginPass: () => {},
    attribute: async () => {},
    withSwitchReset: (_id: string, cut: HostUsageLimitCut) => cut,
    schedulable: () => true,
    askForRelaunchRoom: () => {},
    verdict: (_id: string, cut: HostUsageLimitCut & { resetsAt: number }) => ({
      resetsAt: cut.resetsAt,
      unknownReset: false,
      awaitingRoom: false
    }),
    ready: () => true
  } as unknown as UsageLimitAccountHolds
  return { deps, cold, holds, published }
}

describe('sendDueUsageLimitContinues restart cap', () => {
  it('holds a restart slot until the chat stays idle or has held it for ten minutes', async () => {
    const working = new Set<string>()
    const restarts = new Map<string, { at: number; idleSince?: number }>()
    const sent: string[] = []
    const cut = {
      turnItemId: 't1',
      resetsAt: RESET_AT,
      turnEndedAt: RESET_AT - 1000,
      chain: 0,
      fence: 1
    }
    const cold = Array.from({ length: 14 }, (_, index) => `cold-${index + 1}`)
    let now = 0
    const pass = () => {
      now += 10_000
      return sendDueUsageLimitContinues({
        due: cold.filter((id) => !sent.includes(id)).map((id) => ({ id, at: 0, cut })),
        deps: { agentBusy: (id) => working.has(id), hasLiveAgent: () => false, now: () => now },
        restarts,
        send: async (id) => {
          sent.push(id)
          working.add(id)
        }
      })
    }

    for (let passes = 0; passes < 8; passes += 1) {
      await pass()
    }
    expect(sent).toEqual(cold.slice(0, 12))

    // One idle reading can fall inside a turn; the slot is kept until the next one agrees.
    working.delete('cold-3')
    await pass()
    working.add('cold-3')
    await pass()
    working.delete('cold-3')
    await pass()
    expect(sent).toEqual(cold.slice(0, 12))
    await pass()
    expect(sent).toEqual(cold.slice(0, 13))

    now += 10 * 60_000
    await pass()
    expect(sent).toEqual(cold)
  })

  it('holds a due chat whose distro is stopped, without a restart slot, and sends the next one', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    holdWslDistroStopped('Stopped')
    const chat = (id: string, workspaceId: string, wslDistro: string | null) => ({
      ...makeRecord(id),
      location: { ...makeRecord(id).location, workspaceId, wslDistro }
    })
    const records = new Map([
      ['wsl', chat('wsl', 'repo::\\\\wsl.localhost\\Stopped\\home\\dev\\app', 'Stopped')],
      ['windows', chat('windows', 'repo::C:\\app', null)]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the distro check reads only the record and the logger.
    const reads = {
      store: { getRecord: (id: string) => records.get(id) ?? null },
      logger: { warn: () => {} }
    } as unknown as Parameters<typeof usageLimitContinueHostCalls>[2]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the distro check never uses the host.
    const { distroAsleep } = usageLimitContinueHostCalls({} as never, () => 0, reads)
    const restarts = new Map<string, { at: number; idleSince?: number }>()
    const sent: string[] = []
    const held: string[] = []
    const cut = { resetsAt: RESET_AT }
    try {
      await sendDueUsageLimitContinues({
        due: ['wsl', 'windows'].map((id, at) => ({ id, at, cut })),
        deps: { agentBusy: () => false, hasLiveAgent: () => false, distroAsleep, now: () => 0 },
        restarts,
        send: async (id) => void sent.push(id),
        onDeferred: ({ id }) => held.push(id)
      })
    } finally {
      platform.mockRestore()
    }
    expect(sent).toEqual(['windows'])
    expect(held).toEqual(['wsl'])
    expect([...restarts.keys()]).toEqual(['windows'])
  })
})

describe('superseded scheduled automation sessions', () => {
  it('preserves a newer cancellation when the journal advances during a sweep', async () => {
    const id = 'reused'
    const old = {
      turnItemId: 'old',
      resetsAt: RESET_AT,
      turnEndedAt: RESET_AT - 1000,
      chain: 0,
      fence: 1
    }
    const cuts = new Map([[id, old]])
    const records = new Map([[id, makeRecord(id)]])
    const { deps, cold, holds } = makeTestHarness({ records, cuts, superseded: new Set([id]) })
    const newer = { turnItemId: 'new', resetsAt: RESET_AT + 5000 }
    await runUsageLimitContinueSweep({
      deps,
      holds,
      cold,
      attempts: new Map(),
      restarts: new Map(),
      candidates: [id],
      activeCut: (_id, read) => read,
      noteLimitedCut: () => {
        cuts.set(id, { ...old, ...newer })
        records.set(id, { ...makeRecord(id), usageLimitContinueCancel: newer })
      },
      continuable: () => false,
      eligible: (
        _id,
        _cut
      ): _cut is HostUsageLimitCut & { resetsAt: number; turnEndedAt: number } => false,
      publishScheduled: async () => {}
    })
    expect(records.get(id)?.usageLimitContinueCancel).toEqual(newer)
  })
})

describe('updateUsageLimitCancel', () => {
  it('stores wildcard reset 0 when cancelling a temporary resetFromSwitch cut', async () => {
    const id = 'switched-cut'
    const switchResetAt = RESET_AT - 500
    const rawCut: HostUsageLimitCut = {
      turnItemId: 't1',
      turnEndedAt: RESET_AT - 1000,
      chain: 0,
      fence: 1
    }
    const cuts = new Map([[id, rawCut]])
    const records = new Map([[id, makeRecord(id)]])
    const { deps, cold, holds } = makeTestHarness({ records, cuts, superseded: new Set() })
    holds.withSwitchReset = (_sessionId, cut) => ({
      ...cut,
      resetsAt: switchResetAt,
      resetFromSwitch: true
    })

    await updateUsageLimitCancel({
      deps,
      holds,
      cold,
      activeCut: (_sessionId, read) => read,
      input: { sessionId: id, turnItemId: 't1', resetsAt: switchResetAt },
      write: deps.host.store.cancelUsageLimitContinue,
      allowSwitch: false
    })

    const saved = records.get(id)?.usageLimitContinueCancel
    expect(saved).toEqual({ turnItemId: 't1', resetsAt: 0 })
    expect(cancelsCut(saved, { turnItemId: 't1', resetsAt: RESET_AT })).toBe(true)
  })
})

it('does not auto-send for a limit copied from another computer', () => {
  const record = {
    ...makeRecord('moved'),
    movedFrom: { installationId: 'origin', sessionId: 'before', label: 'Source' }
  }
  const { deps } = makeTestHarness({
    records: new Map([['moved', record]]),
    cuts: new Map(),
    superseded: new Set()
  })
  const cut = { turnItemId: 'limit', resetsAt: RESET_AT, chain: 0 }
  expect(usageLimitCutContinuable(deps.host, 'moved', { ...cut, fence: 0 })).toBe(false)
  expect(usageLimitCutContinuable(deps.host, 'moved', { ...cut, fence: 1 })).toBe(true)
})
