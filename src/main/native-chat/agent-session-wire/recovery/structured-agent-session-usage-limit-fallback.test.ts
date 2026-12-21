/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: fixtures supply only the fields usage-limit recovery reads. */
import { describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import {
  sendUsageLimitProviderFallback,
  UsageLimitProviderFallbackRunner,
  type UsageLimitFallbackAttempt
} from './structured-agent-session-usage-limit-fallback'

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

function harness(order: StructuredAgentId[], unavailable: StructuredAgentId[] = []) {
  const sends: Record<string, unknown>[] = []
  const events: string[] = []
  let current: HostUsageLimitCut | null = limited
  let currentRecord = record
  let asleep = false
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
        candidates: () => order,
        begin: (id: string, to: string) => events.push(`begin ${id} ${to}`),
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
    now: () => RESET_AT - 500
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
    setAsleep: (next: boolean) => (asleep = next)
  }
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

  it('waits while the chat’s workspace is asleep', async () => {
    const rig = harness(['codex'])
    rig.setAsleep(true)
    expect(await rig.move()).toBe('none')
    expect(rig.sends).toHaveLength(0)
  })

  it('refuses the move at admission when the person cancelled it meanwhile', async () => {
    const rig = harness(['codex'])
    let ran = false
    ;(rig.deps as { send: unknown }).send = async (params: { beforeRun: () => Promise<void> }) => {
      rig.setRecord({
        ...record,
        usageLimitContinueCancel: { turnItemId: 'turn-1', resetsAt: RESET_AT }
      } as AgentSessionRecord)
      try {
        await params.beforeRun()
        ran = true
        return { ok: true }
      } catch {
        return { ok: false, refusal: { details: { reason: 'continuationSuperseded' } } }
      }
    }
    expect(await rig.move()).toBe('waiting')
    expect(ran).toBe(false)
    expect(rig.events).toEqual(['begin chat-1 codex', 'abort chat-1'])
  })

  it('never moves a failed switched-account continue that reads as a plain quota limit', async () => {
    const rig = harness(['codex'])
    rig.setCut({ ...limited, signedOut: { at: RESET_AT - 900 } })
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read && { ...limited, chain: 1 },
      () => {},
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
      () => {},
      new Map()
    )
    const budget = { sent: 0 }
    expect(await runner.remaining(['a', 'b', 'c'], undefined, budget)).toEqual([])
    expect(rig.sends).toHaveLength(2)
    expect(budget.sent).toBe(2)
    await runner.remaining(['a', 'b', 'c'])
    expect(rig.sends).toHaveLength(3)
  })

  it('stops after three refused sends and hands the cut back', async () => {
    const rig = harness(['codex'])
    let now = RESET_AT
    ;(rig.deps as { now: () => number }).now = () => now
    ;(rig.deps as { send: unknown }).send = async () => ({
      ok: false,
      refusal: { details: { reason: 'pickUnavailable' } }
    })
    expect(await rig.move()).toBe('waiting')
    now += 61_000
    expect(await rig.move()).toBe('waiting')
    now += 61_000
    expect(await rig.move()).toBe('none')
    now += 61_000
    expect(await rig.move()).toBe('none')
    expect(rig.events.filter((event) => event.startsWith('abort'))).toHaveLength(3)
  })

  it('hands the sweep only the chats whose limit did not move them', async () => {
    const rig = harness(['codex'])
    const moved: string[] = []
    const runner = new UsageLimitProviderFallbackRunner(
      rig.deps,
      rig.cold,
      (_id, read) => read,
      (id) => moved.push(id),
      new Map()
    )
    expect(await runner.remaining(['chat-1'])).toEqual([])
    expect(moved).toEqual(['chat-1'])
    expect(rig.sends).toHaveLength(1)
    rig.setCut(null)
    expect(await runner.remaining(['chat-1'])).toEqual(['chat-1'])
    expect(rig.sends).toHaveLength(1)
  })
})
