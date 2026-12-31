import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
import type { AntigravityAccountUsage } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import * as client from '../../../telemetry/client'
import { validate } from '../../../telemetry/validator'
import { AutomaticSwitchContinuationTracker } from '../../../telemetry/automatic-account-switch-telemetry'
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
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'

const RESET_AT = 1_800_000_000_000

function makeRecord(sessionId: string): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the fields usage-limit recovery reads.
  return {
    sessionId,
    provider: 'claude',
    location: { kind: 'local', workspaceId: 'w1', executionHostId: 'local' }
  } as unknown as AgentSessionRecord
}

it.each([
  ['slow', 'turn_started', undefined, 31_000],
  ['goal error', 'turn_started', undefined, 0],
  ['reset', 'turn_started', undefined, 0],
  ['stop', 'not_continued', 'person_or_newer_work', 0],
  ['quit', 'start_unconfirmed', 'start_unconfirmed', 0],
  ['late refusal', 'failed_other', 'continue_failed', 600_001],
  ['timeout', 'start_unconfirmed', 'start_unconfirmed', 630_000]
] as const)(
  'reports one continuation after %s during startup',
  async (scenario, result, reason, elapsed) => {
    vi.useFakeTimers()
    try {
      let now = 1000
      const tracker = new AutomaticSwitchContinuationTracker(() => now)
      const record = makeRecord('session')
      const track = vi.spyOn(client, 'track').mockReturnValue(true)
      tracker.noteMoved(
        'move',
        {
          id: 'session',
          record,
          home: { variable: 'CLAUDE_CONFIG_DIR', path: '/test' },
          cut: { turnItemId: 'turn', chain: 0, resetsAt: RESET_AT, turnEndedAt: 1000 }
        },
        undefined
      )
      let publish: ((hint: { kind: string; commit?: object }) => void) | undefined
      let send: { dispatchState: string; rejection?: { kind: string } } = {
        dispatchState: 'pending'
      }
      let opener = 'other'
      if (scenario === 'goal error') {
        send = { dispatchState: 'accepted' }
      }
      const reads = {
        runningTurn: async () => ({}),
        threadGoalSource: async () => ({ goal: { status: 'usageLimited' } }),
        submission: async () => send,
        newestTurn: async () => ({ userItemId: agentJournalSubmissionKey(opener) })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only publication and journal reads are needed before the goal deadline.
      const host = {
        deps: {
          store: { getRecord: () => ({ ...record, lease: { runtimeFence: 1 } }) },
          logger: { warn: () => {} },
          adapter: { changeThreadGoal: () => {} },
          agents: {
            capabilities: () => ({ threadGoal: scenario === 'slow' || scenario === 'goal error' })
          }
        },
        mutations: {
          changeThreadGoal: async () => {
            throw new Error('Cannot resume goal')
          }
        },
        conversation: async () => ({ journal: { reads } }),
        observeConversationPublications: (
          _id: string,
          observer: { next: NonNullable<typeof publish> }
        ) => {
          publish = observer.next
          publish({ kind: 'reset' })
          return () => {
            publish = undefined
          }
        }
      } as unknown as Parameters<typeof usageLimitContinueHostCalls>[0]
      const calls = usageLimitContinueHostCalls(host, {
        deps: host.deps,
        sessions: new Map(),
        now: () => 1000
      })
      const done = calls.resumeStoppedGoal!(
        'session',
        'continue',
        tracker.takeStartReport('move', false)
      )
      await vi.advanceTimersByTimeAsync(elapsed)
      opener = 'continue'
      if (scenario === 'reset') {
        now = RESET_AT + 1
      }
      const state = scenario === 'stop' || scenario === 'late refusal' ? 'rejected' : 'accepted'
      send = {
        dispatchState: state,
        rejection:
          state === 'rejected'
            ? { kind: scenario === 'stop' ? 'cancelled' : 'startFailed' }
            : undefined
      }
      const publication = { items: [], promptDispatches: [{ clientMessageId: 'continue', state }] }
      publish?.(scenario === 'quit' ? { kind: 'end' } : { kind: 'commit', commit: { publication } })
      await done
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(0)
      expect(publish).toBeUndefined()
      const events = track.mock.calls.filter(
        ([name]) => name === 'automatic_account_switch_continued'
      )
      expect(events).toHaveLength(1)
      const props = events[0][1]
      expect(props).toMatchObject({ result })
      expect(props && 'reason' in props ? props.reason : undefined).toBe(reason)
      expect(validate('automatic_account_switch_continued', props).ok).toBe(true)
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  }
)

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
    const context = {
      deps: {
        store: { getRecord: (id: string) => records.get(id) ?? null },
        logger: { warn: () => {} }
      },
      now: () => 0
    } as unknown as Parameters<typeof usageLimitContinueHostCalls>[1]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the distro check never uses the host.
    const { distroAsleep } = usageLimitContinueHostCalls({} as never, context)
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
    movedFrom: { installationId: 'other', sessionId: 'old', label: 'Laptop' }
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

it.each([
  ['gemini-2.5-pro', 'claude-sonnet-4'],
  ['claude-sonnet-4', 'gemini-2.5-pro']
])(
  'continues a current Antigravity %s stop once on recovery of the same saved account',
  async (model, other) => {
    const track = vi.spyOn(client, 'track').mockReturnValue(true)
    const ended = RESET_AT - 120_000
    const resetsAt = ended + 4 * 86_400_000
    const home = { variable: 'GEMINI_HOME', path: '/homes/a' }
    const records = new Map<string, AgentSessionRecord>()
    const cuts = new Map<string, HostUsageLimitCut>()
    function stop(sessionId: string, stoppedModel = model, chain = 0) {
      records.set(
        sessionId,
        agentSessionRecordFixture({
          sessionId,
          provider: 'antigravity',
          location: { executionHostId: 'local' },
          accountHome: home,
          launchedAccount: { accountId: 'a', accountHome: home, route: 'managed', fence: 1 },
          providerHandleChain: [
            {
              linkId: sessionId,
              origin: 'created',
              mintedAtFence: 1,
              observedAt: ended,
              handle: {
                agent: 'antigravity',
                transport: 'acp',
                nativeId: sessionId,
                resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: stoppedModel })
              }
            }
          ]
        })
      )
      cuts.set(sessionId, { turnItemId: sessionId, turnEndedAt: ended, resetsAt, chain, fence: 1 })
    }
    stop('chat')
    stop('second')
    stop('cancelled')
    stop('new-message')
    stop('refused', model, 1)
    const { deps } = makeTestHarness({ records, cuts, superseded: new Set() })
    let now = RESET_AT
    let accounts: AntigravityAccountUsage[] = []
    function read(accountId: string, updatedAt: number, usedPercent = 45, live = false) {
      const bucket = { windowMinutes: 10080, resetsAt, resetDescription: null }
      accounts = [
        {
          accountId,
          active: true,
          email: null,
          rateLimits: {
            provider: 'antigravity',
            updatedAt,
            ...(live && { usageMetadata: { source: 'live-session' as const } }),
            status: 'ok',
            error: null,
            session: null,
            weekly: null,
            buckets: [
              {
                ...bucket,
                id: 'gemini-weekly',
                name: 'Gemini',
                usedPercent: model.startsWith('gemini') ? usedPercent : 100
              },
              {
                ...bucket,
                id: '3p-weekly',
                name: 'Third-party',
                usedPercent: model.startsWith('gemini') ? 100 : usedPercent
              }
            ]
          }
        }
      ]
    }
    deps.host.usageLimitAutoContinue = {
      ...deps.host.usageLimitAutoContinue!,
      launchAccountId: () => 'a',
      savedAntigravityUsage: (id) => accounts.find((a) => a.accountId === id)?.rateLimits
    }
    deps.sessions = records
    deps.now = () => now
    const sent: string[] = []
    deps.send = async ({ envelope }) => {
      sent.push(envelope.sessionId)
      cuts.delete(envelope.sessionId)
      controller.invalidateSavedCut(envelope.sessionId)
      const clientMessageId = envelope.clientOperationId
      return {
        ok: true,
        replayed: false,
        fence: 1,
        cursor: { epoch: 'fixture', sequence: 1 },
        value: {
          clientMessageId,
          queued: { messageId: clientMessageId, position: 1, state: 'waiting' }
        }
      }
    }
    let controller = new StructuredAgentSessionUsageLimitContinue(deps)
    const pass = async () => {
      await controller.tick()
      now += 30_000
      await controller.tick()
    }
    try {
      await pass()
      await controller.cancel({ sessionId: 'cancelled', turnItemId: 'cancelled', resetsAt })
      cuts.delete('new-message')
      read('b', now)
      await pass()
      read('a', ended - 1)
      await pass()
      read('a', ended)
      await pass()
      read('a', now, 50, true)
      await pass()
      for (const used of [100, 99, 51]) {
        read('a', now, used)
        await pass()
        expect.soft(sent).toEqual([])
      }
      read('a', now)
      await controller.tick()
      read('a', now, 100)
      await pass()
      expect(sent).toEqual([])
      controller.dispose()
      const loaded = new Map<string, AgentSessionRecord>()
      deps.sessions = loaded
      controller = new StructuredAgentSessionUsageLimitContinue(deps)
      now += 86_400_000
      read('a', ended + 1, 50)
      await pass()
      expect(sent).toEqual([])
      read('a', now, 50)
      stop('undated')
      now += 1_000
      cuts.set('undated', { turnItemId: 'undated', turnEndedAt: now, chain: 0, fence: 1 })
      await pass()
      await pass()
      expect(sent.sort()).toEqual(['chat', 'second'])
      cuts.set('chat', { turnItemId: 'again', turnEndedAt: now, resetsAt, chain: 1, fence: 1 })
      read('a', now + 1, 50)
      stop('other-group', other)
      stop('unknown', 'other')
      records.forEach((record, id) => loaded.set(id, record))
      await pass()
      expect(sent).toHaveLength(2)
      expect(
        track.mock.calls
          .filter(([event]) => event === 'native_chat_early_continue')
          .map(([, props]) => props)
      ).toEqual([
        { provider: 'antigravity', named: false, result: 'sent' },
        { provider: 'antigravity', named: false, result: 'sent' },
        { provider: 'antigravity', named: false, result: 'refused' }
      ])
    } finally {
      track.mockRestore()
      controller.dispose()
    }
  }
)
