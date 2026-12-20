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
        isWorkspaceAsleep: () => false,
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
        getRecord: () => record,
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
    setCut: (cut: HostUsageLimitCut | null) => (current = cut)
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
      (id) => moved.push(id)
    )
    expect(await runner.remaining(['chat-1'])).toEqual([])
    expect(moved).toEqual(['chat-1'])
    expect(rig.sends).toHaveLength(1)
    rig.setCut(null)
    expect(await runner.remaining(['chat-1'])).toEqual(['chat-1'])
    expect(rig.sends).toHaveLength(1)
  })
})
