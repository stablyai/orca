/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: fixtures supply only the fields usage-limit recovery reads. */
import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import type { HostUnresponsiveCut } from '../../agent-session-journal/journal-sql-unresponsive-cut'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitFallbackEntry } from './structured-agent-session-usage-limit-fallback-types'
import { keepMovedModel } from './structured-agent-session-usage-limit-fallback-model'
import {
  reserveUsageLimitLaunch,
  type UsageLimitRestart
} from './structured-agent-session-usage-limit-launch-budget'
import {
  sendUsageLimitProviderFallback,
  UsageLimitProviderFallbackRunner
} from './structured-agent-session-usage-limit-fallback'
import {
  FALLBACK_RETRY_MS,
  UsageLimitFallbackMoves,
  type UsageLimitFallbackAttempt
} from './structured-agent-session-usage-limit-fallback-move-of'

const RESET_AT = 1_800_000_000_000

const record = {
  sessionId: 'chat-1',
  provider: 'claude',
  lease: { runtimeFence: 7 },
  location: { kind: 'local', workspaceId: 'w1', executionHostId: 'local' }
} as unknown as AgentSessionRecord

const limited: HostUsageLimitCut = {
  turnItemId: 'turn-1',
  resetsAt: RESET_AT,
  turnEndedAt: RESET_AT - 1000,
  chain: 0,
  fence: 7
}

type Step = StructuredAgentId | UsageLimitFallbackEntry
const entry = (step: Step): UsageLimitFallbackEntry =>
  typeof step === 'string' ? { agent: step } : step

function harness(initialOrder: Step[], unavailable: StructuredAgentId[] = []) {
  let order = initialOrder
  const sends: Record<string, unknown>[] = []
  const events: string[] = []
  let current: HostUsageLimitCut | null = limited
  let currentRecord = record
  let asleep = false
  let clock = RESET_AT - 500
  const deps = {
    sessions: new Map(),
    readLoadedCut: async () => current,
    readSavedCut: async () => current,
    host: {
      logger: { warn: () => {}, error: () => {} },
      launchAccountHome: undefined,
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isAccountSwitchingEnabled: () => false,
        subscribe: () => () => {},
        isWorkspaceAsleep: () => asleep,
        isSupersededRun: () => false
      },
      usageLimitProviderFallback: {
        candidates: () => order.map(entry),
        begin: (id: string, to: UsageLimitFallbackEntry) =>
          events.push(`begin ${id} ${[to.agent, to.model].filter(Boolean).join(':')}`),
        abort: (id: string) => events.push(`abort ${id}`)
      },
      store: {
        hostId: 'local',
        listVisibleSessionIds: () => ['chat-1'],
        listBackgroundSessionIds: () => [],
        isSessionTabVisible: () => true,
        isSessionInBackground: () => false,
        getRecord: () => currentRecord,
        cancelUsageLimitContinue: async () => record,
        clearUsageLimitContinueCancel: async () => record
      }
    },
    serialize: async (_id: string, run: () => Promise<unknown>) => run(),
    canSwitchTo: (_record: AgentSessionRecord, agent: StructuredAgentId) =>
      !unavailable.includes(agent),
    send: async (params: Record<string, unknown>) => {
      sends.push(params)
      return { ok: true }
    },
    publish: () => {},
    now: () => clock
  } as unknown as UsageLimitContinueDeps
  const cold = {
    has: () => true,
    read: async () => current,
    readForSweep: async () => current
  } as unknown as UsageLimitColdCuts
  const attempts = new Map<string, UsageLimitFallbackAttempt>()
  const move = (cut: HostUsageLimitCut | null = current) =>
    sendUsageLimitProviderFallback({ deps, cold, attempts, id: 'chat-1', cut: cut! })
  return {
    deps,
    cold,
    attempts,
    sends,
    events,
    move,
    setCut: (cut: HostUsageLimitCut | null) => (current = cut),
    setRecord: (next: AgentSessionRecord) => (currentRecord = next),
    setAsleep: (next: boolean) => (asleep = next),
    setOrder: (next: Step[]) => (order = next),
    advance: (ms: number) => (clock += ms)
  }
}

const runnerOf = ({ deps, cold }: ReturnType<typeof harness>, told?: () => void) =>
  new UsageLimitProviderFallbackRunner(deps, cold, (_id, read) => read, new Map(), told)

/** Sends through the admission guard after `meanwhile`, refusing only when the guard supersedes it. */
function admitAfter(rig: ReturnType<typeof harness>, meanwhile: () => void) {
  const admitted: boolean[] = []
  ;(rig.deps as { send: unknown }).send = async (params: { beforeRun?: () => Promise<void> }) => {
    const beforeRun = params.beforeRun
    expect(beforeRun).toBeTypeOf('function')
    meanwhile()
    try {
      await beforeRun!()
    } catch (error) {
      expect(error).toBeInstanceOf(RestartContinuationSupersededError)
      admitted.push(false)
      return { ok: false, refusal: { details: { reason: 'continuationSuperseded' } } }
    }
    admitted.push(true)
    return { ok: true }
  }
  return admitted
}

describe('usage-limit provider fallback', () => {
  it('continues the same chat on the next agent, once', async () => {
    const rig = harness(['codex', 'gemini'])
    expect(await rig.move()).toBe('sent')
    expect(rig.sends).toHaveLength(1)
    expect(rig.sends[0]).toMatchObject({
      usageLimitContinuationOfTurnItemId: 'turn-1',
      targetSelection: { agent: 'codex' },
      envelope: { sessionId: 'chat-1', expectedRuntimeFence: 7 },
      expectedContinuationLaunch: { runtimeFence: 7 }
    })
    expect(rig.events).toEqual(['begin chat-1 codex'])
    expect(await rig.move()).toBe('waiting')
    expect(rig.sends).toHaveLength(1)
  })

  it('moves to the entry’s model and effort, skipping the agent and model it runs on', async () => {
    const opus = { agent: 'claude', model: 'opus', effort: 'high' } as const
    const rig = harness([opus, { agent: 'claude', model: 'sonnet' }, 'codex'])
    expect(await rig.move()).toBe('sent')
    expect(rig.sends[0]).toMatchObject({
      targetSelection: { agent: 'claude', options: { model: 'opus', effort: 'high' } }
    })
    const onOpus = harness([opus, { agent: 'claude', model: 'sonnet' }, 'codex'])
    onOpus.setRecord({ ...record, options: { model: 'opus' } } as AgentSessionRecord)
    expect(await onOpus.move()).toBe('sent')
    expect(onOpus.sends[0]?.targetSelection).toEqual({
      agent: 'claude',
      options: { model: 'sonnet' }
    })
    expect(onOpus.events).toEqual(['begin chat-1 claude:sonnet'])
  })

  it('notes a same-agent move before the moved model is saved', async () => {
    const rig = harness([{ agent: 'claude', model: 'opus' }])
    const moves = new UsageLimitFallbackMoves()
    let seenWhileSaving: string | undefined
    Object.assign(rig.deps.host.store, {
      replaceSessionOptions: async () => {
        seenWhileSaving = moves.sentFor('chat-1', 'turn-1')?.clientMessageId
        return record
      }
    })
    const outcome = await sendUsageLimitProviderFallback({
      deps: rig.deps,
      cold: rig.cold,
      attempts: rig.attempts,
      id: 'chat-1',
      cut: limited,
      moves
    })
    expect(outcome).toBe('sent')
    const sent = rig.sends[0] as { envelope: { clientOperationId: string } }
    expect(seenWhileSaving).toBe(sent.envelope.clientOperationId)
  })

  it('resumes the goal the limit stopped once the move is accepted', async () => {
    const rig = harness(['codex'])
    const resumed: [string, string][] = []
    Object.assign(rig.deps, {
      resumeStoppedGoal: async (id: string, clientMessageId: string) => {
        resumed.push([id, clientMessageId])
      }
    })
    expect(await rig.move()).toBe('sent')
    const sent = rig.sends[0] as { envelope: { clientOperationId: string } }
    expect(resumed).toEqual([['chat-1', sent.envelope.clientOperationId]])
  })

  it('skips an agent the host cannot run', async () => {
    const rig = harness(['codex', 'gemini'], ['codex'])
    await rig.move()
    expect(rig.sends[0]).toMatchObject({ targetSelection: { agent: 'gemini' } })
  })

  it.each([
    ['no fallback agents', [], limited],
    [
      'a model the person picked for that turn',
      ['codex'],
      { ...limited, explicitPick: true as const }
    ],
    [
      'a failed continue on a switched account',
      ['codex'],
      { ...limited, signedOut: { at: RESET_AT - 900 } }
    ],
    ['a limit that is no usage limit', ['codex'], { ...limited, switchOnly: true as const }],
    ['a chain already spent', ['codex'], { ...limited, chain: 5 }]
  ] as const)('leaves %s to the usual continue', async (_name, order, cut) => {
    const rig = harness([...order])
    expect(await rig.move(cut)).toBe('none')
    expect(rig.sends).toHaveLength(0)
  })

  it('moves a hung turn whose chat got a new model meanwhile, though a limited one stays on it', async () => {
    const rig = harness(['codex'])
    rig.setRecord({
      ...record,
      options: { model: 'sonnet' },
      lastModelPick: { fromModel: 'opus', toModel: 'sonnet', changedBy: { at: RESET_AT - 800 } }
    } as AgentSessionRecord)
    expect(await rig.move()).toBe('none')
    const hung: HostUnresponsiveCut = { ...limited, unresponsive: 'hung' }
    expect(await rig.move(hung)).toBe('sent')
  })

  it('waits while the chat’s workspace is asleep', async () => {
    const rig = harness(['codex'])
    rig.setAsleep(true)
    expect(await rig.move()).toBe('none')
    expect(rig.sends).toHaveLength(0)
  })

  it('waits without launching while the chat’s distro is stopped', async () => {
    const rig = harness(['codex'])
    Object.assign(rig.deps, { distroAsleep: async () => true })
    expect(await rig.move()).toBe('waiting')
    expect(rig.sends).toHaveLength(0)
    expect(rig.events).toEqual([])
  })

  it('goes on after the refused entry once a workspace that slept between attempts wakes', async () => {
    const rig = harness(['codex', 'gemini'])
    const refuse = { ok: false, refusal: { code: 'agent_session_operation_invalid' } }
    let now = RESET_AT - 500_000
    Object.assign(rig.deps, {
      now: () => now,
      send: async (params: Record<string, unknown>) => {
        rig.sends.push(params)
        return refuse
      }
    })
    await rig.move()
    now += 61_000
    rig.setAsleep(true)
    expect(await rig.move()).toBe('none')
    rig.setAsleep(false)
    await rig.move()
    expect(rig.sends.map((send) => send.targetSelection)).toEqual([
      { agent: 'codex' },
      { agent: 'gemini' }
    ])
  })

  it('moves a chat woken after its workspace was released', async () => {
    const rig = harness(['codex'])
    Object.assign(rig.deps.host.usageLimitAutoContinue!, {
      isWorkspaceAsleep: (_id: string, _host?: string, awake?: boolean) => awake !== true
    })
    expect(await rig.move()).toBe('sent')
    const asleep = harness(['codex'])
    asleep.setRecord({ ...record, sleptAt: 1 } as AgentSessionRecord)
    Object.assign(asleep.deps.host.usageLimitAutoContinue!, {
      isWorkspaceAsleep: (_id: string, _host?: string, awake?: boolean) => awake !== true
    })
    expect(await asleep.move()).toBe('none')
  })

  it('refuses the move at admission when the person cancelled it meanwhile', async () => {
    const rig = harness(['codex'])
    const admitted = admitAfter(rig, () =>
      rig.setRecord({
        ...record,
        usageLimitContinueCancel: { turnItemId: 'turn-1', resetsAt: RESET_AT }
      } as AgentSessionRecord)
    )
    expect(await rig.move()).toBe('waiting')
    expect(admitted).toEqual([false])
    expect(rig.events).toEqual(['begin chat-1 codex', 'abort chat-1'])
  })

  it('refuses the move at admission when the owner withdrew that fallback meanwhile', async () => {
    const rig = harness(['codex'])
    const admitted = admitAfter(rig, () => rig.setOrder([]))
    expect(await rig.move()).toBe('waiting')
    expect(admitted).toEqual([false])
    expect(rig.events).toEqual(['begin chat-1 codex', 'abort chat-1'])
  })

  it('admits an unchanged fallback through the same guard', async () => {
    const rig = harness(['codex'])
    const admitted = admitAfter(rig, () => {})
    expect(await rig.move()).toBe('sent')
    expect(admitted).toEqual([true])
  })

  it('keeps a move whose admission read failed unsent and retryable', async () => {
    const rig = harness(['codex'])
    const read = rig.cold.read
    ;(rig.cold as { read: unknown }).read = async () => {
      throw new Error('read failed')
    }
    const sentAgents: unknown[] = []
    ;(rig.deps as { send: unknown }).send = async (params: {
      beforeRun?: () => Promise<void>
      targetSelection?: { agent?: string }
    }) => {
      await params.beforeRun!()
      sentAgents.push(params.targetSelection?.agent)
      return { ok: true }
    }
    await rig.move()
    expect(rig.attempts.get('chat-1')).toMatchObject({ count: 1 })
    expect(rig.attempts.get('chat-1')?.sent).toBeUndefined()
    expect(rig.events).toEqual(['begin chat-1 codex', 'abort chat-1'])
    expect(sentAgents).toEqual([])

    ;(rig.cold as { read: unknown }).read = read
    rig.advance(FALLBACK_RETRY_MS + 1)
    expect(await rig.move()).toBe('sent')
    expect(sentAgents).toEqual(['codex'])
  })

  it('takes a restart slot for the new agent even while the old one is live', async () => {
    const rig = harness(['codex'])
    Object.assign(rig.deps, { agentBusy: () => true, hasLiveAgent: () => true })
    const restarts = new Map<string, { at: number }>(
      Array.from({ length: 12 }, (_, i) => [`busy-${i}`, { at: RESET_AT - 500 }])
    )
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read,
      restarts
    )
    expect(await runner.remaining(['chat-1'])).toEqual([])
    expect(rig.sends).toHaveLength(0)
    restarts.delete('busy-0')
    await runner.remaining(['chat-1'])
    expect(rig.sends).toHaveLength(1)
    expect(restarts.has('chat-1')).toBe(true)
  })

  it('never moves a failed switched-account continue that reads as a plain quota limit', async () => {
    const rig = harness(['codex'])
    rig.setCut({ ...limited, signedOut: { at: RESET_AT - 900 } })
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read && { ...limited, chain: 1 },
      new Map()
    )
    expect(await runner.remaining(['chat-1'])).toEqual(['chat-1'])
    expect(rig.sends).toHaveLength(0)
  })

  it('spends the usual continue’s per-pass sends and leaves the rest for a later pass', async () => {
    const rig = harness(['codex'])
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read,
      new Map()
    )
    const budget = { sent: 0 }
    expect(await runner.remaining(['a', 'b', 'c'], undefined, budget)).toEqual([])
    expect(rig.sends).toHaveLength(2)
    expect(budget.sent).toBe(2)
    await runner.remaining(['a', 'b', 'c'])
    expect(rig.sends).toHaveLength(3)
  })

  it('gives back the launch of a refused move, so a later chat in the pass still moves', async () => {
    const rig = harness(['codex'])
    const chat = (params: unknown) =>
      (params as { envelope: { sessionId: string } }).envelope.sessionId
    ;(rig.deps as { send: unknown }).send = async (params: Record<string, unknown>) => {
      rig.sends.push(params)
      return chat(params) === 'c'
        ? { ok: true }
        : { ok: false, refusal: { details: { reason: 'pickUnavailable' } } }
    }
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read,
      new Map()
    )
    const budget = { sent: 0 }
    await runner.remaining(['a', 'b', 'c'], undefined, budget)
    expect(rig.sends.map(chat)).toEqual(['a', 'b', 'c'])
    expect(budget.sent).toBe(1)
  })

  it('tries each next agent after a refusal and stops after three refused sends', async () => {
    const rig = harness(['codex', 'gemini', 'grok', 'opencode'])
    let now = RESET_AT
    ;(rig.deps as { now: () => number }).now = () => now
    ;(rig.deps as { send: unknown }).send = async (params: Record<string, unknown>) => {
      rig.sends.push(params)
      return { ok: false, refusal: { details: { reason: 'pickUnavailable' } } }
    }
    expect(await rig.move()).toBe('waiting')
    now += 61_000
    expect(await rig.move()).toBe('waiting')
    now += 61_000
    expect(await rig.move()).toBe('none')
    now += 61_000
    expect(await rig.move()).toBe('none')
    expect(rig.sends.map((send) => (send.targetSelection as { agent: string }).agent)).toEqual([
      'codex',
      'gemini',
      'grok'
    ])
  })

  it('hands the cut back once every listed agent refused, without starting the list over, and tells who waits', async () => {
    const rig = harness(['codex'])
    let whileSending: unknown
    const send = vi.fn(async () => {
      rig.setCut(null)
      whileSending = await runner.moveOf('chat-1', 'turn-1')
      rig.setCut(limited)
      return { ok: false, refusal: { details: { reason: 'no' } } }
    })
    Object.assign(rig.deps, { send, sessions: new Map([['chat-1', {}]]) })
    const told = vi.fn()
    const runner = runnerOf(rig, told)
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({ kind: 'due' })
    expect(await runner.remaining(['chat-1'])).toEqual([])
    expect(whileSending).toEqual({ kind: 'due' })
    expect(told).not.toHaveBeenCalled()
    for (let pass = 0; pass < 2; pass += 1) {
      rig.advance(FALLBACK_RETRY_MS + 1_000)
      expect(await runner.remaining(['chat-1'])).toEqual(['chat-1'])
    }
    expect(told.mock.calls).toEqual([['chat-1']])
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({ kind: 'none' })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('keeps retrying an unresponsive chat after a retry whose read failed', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: RESET_AT - 500 })
    try {
      const rig = harness(['codex', 'gemini'])
      const reads = [limited, new Error('read failed'), limited]
      Object.assign(rig.deps, {
        now: () => Date.now(),
        readUnresponsiveCut: async () => {
          const next = reads.shift() ?? limited
          if (next instanceof Error) {
            throw next
          }
          return next
        },
        send: async (params: Record<string, unknown>) => {
          rig.sends.push(params)
          return rig.sends.length === 1
            ? { ok: false, refusal: { details: { reason: 'pickUnavailable' } } }
            : { ok: true }
        }
      })
      const runner = runnerOf(rig)
      expect(await runner.moveUnresponsive('chat-1')).toBe('waiting')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(rig.sends).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(rig.sends.map((send) => (send.targetSelection as { agent: string }).agent)).toEqual([
        'codex',
        'gemini'
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('tries a failed chat’s same-agent move again when its send was never made, and keeps its run waiting', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: RESET_AT - 500 })
    try {
      const rig = harness([{ agent: 'claude', model: 'sonnet' }])
      rig.setCut(null)
      let taken = false
      Object.assign(rig.deps, {
        now: () => Date.now(),
        readUnresponsiveCut: async () => limited,
        moveSubmitted: async () => false,
        moveTaken: async () => taken,
        send: async (params: Record<string, unknown>) => {
          rig.sends.push(params)
          if (rig.sends.length === 1) {
            throw new Error('fault before commit')
          }
          taken = true
          return { ok: true }
        }
      })
      const runner = runnerOf(rig)
      expect(await runner.moveUnresponsive('chat-1')).toBe('waiting')
      expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({ kind: 'due' })
      expect(await runner.moveOf('chat-1', 'another-turn')).toEqual({ kind: 'none' })
      await vi.advanceTimersByTimeAsync(FALLBACK_RETRY_MS)
      expect(rig.sends).toHaveLength(2)
      expect(runner.isMovingUnresponsive('chat-1')).toBe(false)
      expect(await runner.moveOf('chat-1', 'turn-1')).toMatchObject({ kind: 'moved' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a run on its turn until the move switches, and lets it follow the replacement of a refused switch', async () => {
    const rig = harness(['codex', 'gemini'])
    const refusedSends = new Set<string>()
    Object.assign(rig.deps, {
      moveRefused: async (_id: string, clientMessageId: string) => refusedSends.has(clientMessageId)
    })
    const runner = runnerOf(rig)
    const sendIds = () =>
      rig.sends.map((send) => (send as { envelope: { clientOperationId: string } }).envelope)
    await runner.remaining(['chat-1'])
    const [first] = sendIds()
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({ kind: 'due' })
    refusedSends.add(first!.clientOperationId)
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({ kind: 'due' })
    rig.advance(FALLBACK_RETRY_MS)
    await runner.remaining(['chat-1'])
    expect(rig.events).toEqual(['begin chat-1 codex', 'begin chat-1 gemini'])
    const [, second] = sendIds()
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({ kind: 'due' })
    rig.setRecord({ ...record, provider: 'gemini' } as AgentSessionRecord)
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({
      kind: 'moved',
      clientMessageId: second!.clientOperationId
    })
  })

  it('follows a move whose agent took its send though the chat moved past that agent since', async () => {
    const rig = harness(['codex', 'gemini'])
    const taken = new Set<string>()
    Object.assign(rig.deps, {
      moveTaken: async (_id: string, clientMessageId: string) => taken.has(clientMessageId)
    })
    const runner = runnerOf(rig)
    await runner.remaining(['chat-1'])
    const sent = (rig.sends[0] as { envelope: { clientOperationId: string } }).envelope
    // Codex took the move and then moved the chat on to gemini before the run read again.
    taken.add(sent.clientOperationId)
    rig.setRecord({ ...record, provider: 'gemini' } as AgentSessionRecord)
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({
      kind: 'moved',
      clientMessageId: sent.clientOperationId
    })
  })

  it('follows a move a restart forgot, by the move its bot recorded, unless that was refused', async () => {
    const rig = harness(['codex', 'gemini'])
    Object.assign(rig.deps.host.usageLimitProviderFallback!, {
      movedOn: (_record: AgentSessionRecord, turnItemId: string) =>
        turnItemId === 'turn-1' ? 'move-1' : undefined
    })
    // A fresh runner, as after a restart, while the chat runs the fallback agent's own turn.
    const runner = runnerOf(rig)
    rig.setRecord({ ...record, provider: 'codex' } as AgentSessionRecord)
    rig.setCut({ ...limited, turnItemId: 'turn-2' })
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({
      kind: 'moved',
      clientMessageId: 'move-1'
    })
    rig.setCut(limited)
    Object.assign(rig.deps, { moveRefused: async (_id: string, sent: string) => sent === 'move-1' })
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({ kind: 'due' })
  })

  it.each([
    ['waits for a move whose send threw after it was made', true, 'due'],
    ['waits for the next try when the send that threw was never made', false, 'due']
  ] as const)('a run %s', async (_name, submitted, kind) => {
    const rig = harness(['codex'])
    Object.assign(rig.deps, {
      send: async () => {
        throw new Error('fault after commit')
      },
      moveSubmitted: async () => submitted
    })
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read,
      new Map()
    )
    await runner.remaining(['chat-1'])
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({ kind })
  })

  it('tries a send that was never made again, and hands the chat back once its tries are spent', async () => {
    const rig = harness(['codex'])
    let sends = 0
    Object.assign(rig.deps, {
      send: async () => {
        sends += 1
        throw new Error('fault before commit')
      },
      moveSubmitted: async () => false
    })
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read,
      new Map()
    )
    for (const tries of [1, 2, 3]) {
      expect(await runner.remaining(['chat-1'])).toEqual([])
      expect(sends).toBe(tries)
      rig.advance(FALLBACK_RETRY_MS)
    }
    expect(await runner.remaining(['chat-1'])).toEqual(['chat-1'])
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({ kind: 'none' })
    expect(sends).toBe(3)
  })

  it('follows a same-agent move only once its agent took the send', async () => {
    const rig = harness([{ agent: 'claude', model: 'sonnet' }])
    let taken = false
    Object.assign(rig.deps, { moveTaken: async () => taken })
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read,
      new Map()
    )
    await runner.remaining(['chat-1'])
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({ kind: 'due' })
    taken = true
    expect(await runner.moveOf('chat-1', 'turn-1')).toMatchObject({ kind: 'moved' })
  })

  it('tells a run no move comes when the only entry is the model its limited turn ran', async () => {
    const rig = harness([{ agent: 'claude', model: 'opus' }])
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read,
      new Map()
    )
    rig.setCut({ ...limited, model: 'opus' })
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({ kind: 'none' })
  })

  it.each([
    ['', 'codex' as const],
    [' of the same agent', { agent: 'claude' as const, model: 'sonnet' }]
  ])('ends a run on its limit once the last fallback move%s is refused', async (_name, step) => {
    const rig = harness([step])
    Object.assign(rig.deps, { moveRefused: async () => true })
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read,
      new Map()
    )
    await runner.remaining(['chat-1'])
    expect(await runner.moveOf('chat-1', 'turn-1')).toEqual({ kind: 'none' })
  })

  it('hands the sweep only the chats whose limit did not move them', async () => {
    const rig = harness(['codex'])
    const moved: string[] = []
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read,
      new Map()
    )
    const note = (id: string) => void moved.push(id)
    expect(await runner.remaining(['chat-1'], undefined, undefined, note)).toEqual([])
    expect(moved).toEqual(['chat-1'])
    expect(rig.sends).toHaveLength(1)
    rig.setCut(null)
    expect(await runner.remaining(['chat-1'])).toEqual(['chat-1'])
    expect(rig.sends).toHaveLength(1)
  })

  it('remembers a taken move while its cut is unreadable or hidden by its delivery', async () => {
    const rig = harness(['codex', 'gemini'])
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read,
      new Map()
    )
    await runner.remaining(['chat-1'])
    rig.setCut('unreadable' as never)
    await runner.remaining(['chat-1'])
    rig.setCut(null)
    await runner.remaining(['chat-1'])
    rig.setCut(limited)
    await runner.remaining(['chat-1'])
    expect(rig.sends).toHaveLength(1)
  })

  it('goes on to the next entry when a same-agent move never started', async () => {
    const rig = harness([{ agent: 'claude', model: 'sonnet' }, 'codex'])
    let now = RESET_AT - 500
    let refused = false
    Object.assign(rig.deps, { now: () => now, moveRefused: async () => refused })
    expect(await rig.move()).toBe('sent')
    expect(await rig.move()).toBe('waiting')
    refused = true
    now += 61_000
    expect(await rig.move()).toBe('sent')
    expect(rig.sends[1]?.targetSelection).toEqual({ agent: 'codex' })
  })

  it('keeps refused entries past a superseded move, and hands the cut back once it reset', async () => {
    const rig = harness(['codex', 'gemini'])
    let now = RESET_AT - 200_000
    let reason = 'pickUnavailable'
    Object.assign(rig.deps, {
      now: () => now,
      send: async (params: Record<string, unknown>) => {
        rig.sends.push(params)
        return { ok: false, refusal: { details: { reason } } }
      }
    })
    expect(await rig.move()).toBe('waiting')
    reason = 'continuationSuperseded'
    now += 61_000
    expect(await rig.move()).toBe('waiting')
    now = RESET_AT + 1
    expect(await rig.move()).toBe('none')
    expect(rig.sends.map((send) => (send.targetSelection as { agent: string }).agent)).toEqual([
      'codex',
      'gemini',
      'gemini'
    ])
  })

  it('never moves a chat back to the model its limited turn ran', async () => {
    const rig = harness([{ agent: 'claude', model: 'opus' }, 'codex'])
    await rig.move({ ...limited, model: 'opus' })
    expect(rig.sends[0]?.targetSelection).toEqual({ agent: 'codex' })
  })

  it('saves the moved model even when the chat changed during the first write', async () => {
    const rig = harness([])
    let saved = { ...record, updatedAt: 1, options: { model: 'opus' } } as AgentSessionRecord
    let writes = 0
    rig.setRecord(saved)
    Object.assign(rig.deps.host.store, {
      replaceSessionOptions: async (args: { options: Record<string, string> }) => {
        writes += 1
        saved = { ...saved, updatedAt: saved.updatedAt + 1 }
        if (writes > 1) {
          saved = { ...saved, options: args.options }
        }
        rig.setRecord(saved)
        return saved
      }
    })
    await keepMovedModel(
      rig.deps,
      'chat-1',
      { agent: 'claude', model: 'sonnet' },
      { options: { model: 'opus' } }
    )
    expect(saved.options).toEqual({ model: 'sonnet' })
  })

  it('keeps a pick that went away from the starting model and back during the move', async () => {
    const rig = harness([{ agent: 'claude', model: 'sonnet' }])
    const started = { ...record, updatedAt: 1, options: { model: 'opus' } } as AgentSessionRecord
    const saves: unknown[] = []
    rig.setRecord(started)
    Object.assign(rig.deps.host.store, {
      replaceSessionOptions: async (args: { options: Record<string, string> }) => {
        saves.push(args.options)
        return { ...started, options: args.options }
      }
    })
    const pickDuringSend = (pick: Partial<AgentSessionRecord>) =>
      Object.assign(rig.deps, {
        send: async () => {
          rig.setRecord({ ...started, updatedAt: 3, ...pick })
          return { ok: true }
        }
      })
    pickDuringSend({
      lastModelPick: { fromModel: 'haiku', toModel: 'opus', changedBy: { at: 3 } }
    } as Partial<AgentSessionRecord>)
    expect(await rig.move()).toBe('sent')
    expect(saves).toEqual([])
    rig.setRecord(started)
    rig.attempts.clear()
    pickDuringSend({})
    expect(await rig.move()).toBe('sent')
    expect(saves).toEqual([{ model: 'sonnet' }])
  })

  it('keeps a restart slot another send still holds', () => {
    const { deps } = harness([])
    Object.assign(deps, { agentBusy: () => true, hasLiveAgent: () => false })
    const restarts = new Map<string, UsageLimitRestart>()
    const reserve = () => reserveUsageLimitLaunch(deps, restarts, { sent: 0 }, 'chat-1')!
    const releaseFirst = reserve()
    const releaseSecond = reserve()
    releaseFirst()
    expect(restarts.has('chat-1')).toBe(true)
    releaseSecond()
    expect(restarts.has('chat-1')).toBe(false)
  })
})

it('keeps an earlier move of a chat that moved again, so a run on that turn still follows it', () => {
  const moves = new UsageLimitFallbackMoves()
  const sent = (clientMessageId: string) => ({ clientMessageId, entry: 'codex', agent: 'codex' })
  moves.note('chat', 'turn-a', sent('move-a'))
  moves.note('chat', 'turn-b', sent('move-b'))
  expect(moves.sentFor('chat', 'turn-a')?.clientMessageId).toBe('move-a')
  expect(moves.sentFor('chat', 'turn-b')?.clientMessageId).toBe('move-b')
  expect(moves.sentFor('other', 'turn-a')).toBeUndefined()
})
