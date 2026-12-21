import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  attachTerminalUsageLimitPauses,
  TerminalUsageLimitPauses
} from './terminal-usage-limit-pauses'
import { withPinnedWorktrees } from '../../../providers/accounts/automatic-switch-pinned-worktrees'
import { indexAccountUsageObservations } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AgentHookEventPayload } from '../../../../shared/agent-hook-listener/listener-event'

const HOUR = 60 * 60_000
const RESET = 10 * HOUR

function spent(updatedAt: number): ProviderRateLimits {
  return {
    provider: 'claude',
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: RESET, resetDescription: null },
    weekly: null,
    updatedAt,
    error: null,
    status: 'ok'
  }
}

function event(hookEventName: string, extra: Partial<AgentHookEventPayload> = {}) {
  return {
    paneKey: 'tab-1:leaf-1',
    worktreeId: 'repo::wt-1',
    connectionId: null,
    hookEventName,
    ...extra
  }
}

function rig(pins: Record<string, string> = { 'repo::wt-1': 'acct-a' }) {
  let now = RESET - HOUR
  const send = vi.fn(async () => true)
  const pauses = new TerminalUsageLimitPauses({
    pinnedAccount: (worktreeId) => pins[worktreeId],
    reading: () => spent(now),
    requestReading: () => {},
    send,
    now: () => now
  })
  return { pauses, send, at: (time: number) => (now = time) }
}

const limited = event('StopFailure', {
  payload: { mainAgent: { failure: { error: 'rate_limit' } } } as never,
  turnEndedAt: 1
})

describe('TerminalUsageLimitPauses', () => {
  it('continues a pinned terminal once, after its account resets', async () => {
    const { pauses, send, at } = rig()
    pauses.observe(limited)
    await pauses.tick()
    expect(send).not.toHaveBeenCalled()

    at(RESET + 2 * 60_000)
    await pauses.tick()
    pauses.observe(limited)
    await pauses.tick()

    expect(send).toHaveBeenCalledTimes(1)
  })

  it('leaves the terminal alone once the person prompts before the reset', async () => {
    const { pauses, send, at } = rig()
    pauses.observe(limited)
    pauses.observe(event('UserPromptSubmit'))
    at(RESET + 2 * 60_000)
    await pauses.tick()

    expect(send).not.toHaveBeenCalled()
  })

  it('never continues a terminal outside a pinned worktree', async () => {
    const { pauses, send, at } = rig({})
    pauses.observe(limited)
    at(RESET + 2 * 60_000)
    await pauses.tick()

    expect(send).not.toHaveBeenCalled()
  })
})

// Reviewer scenario (PR #43135): two "Review" Claude terminals in sibling worktrees, A pinned to
// account A and B to account B. A hits its limit, the person works in B and the selection moves
// to B; when A's account resets, A continues in its own pane on A and B is never touched.
describe('sibling pinned worktrees at a usage limit', () => {
  const T0 = Date.UTC(2026, 11, 21, 12)
  const A_RESET = T0 + HOUR
  const PANES = { 'repo::A': 'tab-a:leaf', 'repo::B': 'tab-b:leaf' } as const
  const reading = (accountId: string, usedPercent: number, resetsAt: number) =>
    ({
      provider: 'claude',
      session: { usedPercent, windowMinutes: 300, resetsAt, resetDescription: null },
      weekly: null,
      updatedAt: Date.now(),
      error: null,
      status: 'ok',
      usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
    }) as ProviderRateLimits

  afterEach(() => vi.useRealTimers())

  it('resumes A on account A after its reset, leaving B and automatic switching alone', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(T0)
    const settings = { claudeAccountPinsByWorktree: { 'repo::A': 'acct-a', 'repo::B': 'acct-b' } }
    let selected = 'acct-a'
    const readings = new Map([
      ['acct-a', reading('acct-a', 100, A_RESET)],
      ['acct-b', reading('acct-b', 20, T0 + 4 * HOUR)]
    ])
    const service = {
      usageReadingAccount: () => ({ provenance: `profile:${selected}` }),
      cachedAccountUsage: () =>
        indexAccountUsageObservations(
          readings.get(selected),
          [...readings].map(([accountId, rateLimits]) => ({ accountId, rateLimits }))
        ),
      requestUsageReading: vi.fn(),
      fetchInactiveClaudeAccountsOnOpen: vi.fn(async () => {})
    }
    let listener: (row: AgentHookEventPayload) => void = () => {}
    const sendTerminalAgentPrompt = vi.fn(async () => ({ accepted: true }))
    const detach = attachTerminalUsageLimitPauses(
      { subscribeEnrichedStatus: (l) => ((listener = l), () => {}) },
      {
        getTerminalHandleForPaneKey: (paneKey) => `handle:${paneKey}`,
        sendTerminalAgentPrompt,
        readSettings: () => settings,
        usageRateLimits: () => service as never
      }
    )
    const row = (worktreeId: keyof typeof PANES, hookEventName: string, extra = {}) =>
      ({
        paneKey: PANES[worktreeId],
        worktreeId,
        connectionId: null,
        hookEventName,
        ...extra
      }) as AgentHookEventPayload
    const limitOnA = row('repo::A', 'StopFailure', {
      payload: { mainAgent: { failure: { error: 'rate_limit' } } } as never,
      turnEndedAt: T0
    })

    // Automatic switching never moves a pinned pane nor switches for its limit; unpinned C still can.
    const fakePane = (worktreeId: string) => ({ pty: { worktreeId }, paneKey: worktreeId })
    const adapter = withPinnedWorktrees(
      {
        provider: 'claude',
        terminal: {
          agents: ['claude'],
          resumes: true,
          hostAccount: () => selected,
          paneAccount: () => undefined,
          limit: () => ({ resetAt: A_RESET }) as never,
          panes: async () => [fakePane('repo::A'), fakePane('repo::C')] as never
        }
      } as never,
      () => settings,
      { ptysById: new Map() }
    )
    const guarded = adapter.terminal!
    expect(adapter.excludesWorkspace!('repo::A')).toBe(true)
    expect(adapter.excludesWorkspace!('repo::C')).toBe(false)
    expect(guarded.limit!(limitOnA as never, T0)).toBeNull()
    expect(guarded.limit!(row('repo::B', 'Stop') as never, T0)).toBeNull()
    expect(guarded.limit!({ ...limitOnA, worktreeId: 'repo::C' } as never, T0)).not.toBeNull()
    expect((await guarded.panes()).map((pane) => pane.pty.worktreeId)).toEqual(['repo::C'])

    listener(limitOnA)
    // The person works in B, and the selected account moves to B.
    listener(row('repo::B', 'UserPromptSubmit'))
    listener(row('repo::B', 'Stop'))
    selected = 'acct-b'
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(sendTerminalAgentPrompt).not.toHaveBeenCalled()

    // A's own account resets; B's reading never counts for A.
    vi.setSystemTime(A_RESET + 2 * 60_000)
    readings.set('acct-a', reading('acct-a', 0, A_RESET + 5 * HOUR))
    await vi.advanceTimersByTimeAsync(10_000)

    expect(sendTerminalAgentPrompt).toHaveBeenCalledTimes(1)
    expect(sendTerminalAgentPrompt).toHaveBeenCalledWith(
      `handle:${PANES['repo::A']}`,
      'continue',
      expect.anything()
    )
    expect(settings.claudeAccountPinsByWorktree['repo::A']).toBe('acct-a')
    detach()
  })
})
