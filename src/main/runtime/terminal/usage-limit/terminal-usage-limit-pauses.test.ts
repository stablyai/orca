import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  attachTerminalUsageLimitPauses,
  TerminalUsageLimitPauses,
  type PauseEvent,
  type PauseRuntime
} from './terminal-usage-limit-pauses'
import { withPinnedWorktrees } from '../../../providers/accounts/automatic-switch-pinned-worktrees'
import type { AutomaticSwitchTerminalAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { makePty, makeRow } from '../recovery/terminal-usage-limit.test-fixture'
import { indexAccountUsageObservations } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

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

function event(
  hookEventName: string,
  extra: Partial<PauseEvent> = {},
  worktreeId = 'repo::wt-1'
): PauseEvent {
  return { paneKey: `${worktreeId}:leaf`, worktreeId, connectionId: null, hookEventName, ...extra }
}

const rateLimited = (turnEndedAt: number, worktreeId?: string) =>
  event(
    'StopFailure',
    {
      payload: {
        mainAgent: { state: 'done', stateStartedAt: 0, failure: { error: 'rate_limit' } }
      },
      turnEndedAt
    },
    worktreeId
  )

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

describe('TerminalUsageLimitPauses', () => {
  afterEach(() => vi.useRealTimers())

  it('continues a pinned terminal once, after its account resets', async () => {
    const { pauses, send, at } = rig()
    pauses.observe(rateLimited(1))
    await pauses.tick()
    expect(send).not.toHaveBeenCalled()

    at(RESET + 2 * 60_000)
    await pauses.tick()
    pauses.observe(rateLimited(1))
    await pauses.tick()

    expect(send).toHaveBeenCalledTimes(1)
    pauses.stop()
  })

  it('leaves the terminal alone once the person prompts before the reset', async () => {
    const { pauses, send, at } = rig()
    pauses.observe(rateLimited(1))
    pauses.observe(event('UserPromptSubmit'))
    at(RESET + 2 * 60_000)
    await pauses.tick()

    expect(send).not.toHaveBeenCalled()
  })

  it('never continues a terminal outside a pinned worktree', async () => {
    const { pauses, send, at } = rig({})
    pauses.observe(rateLimited(1))
    at(RESET + 2 * 60_000)
    await pauses.tick()

    expect(send).not.toHaveBeenCalled()
  })

  // Reviewer scenario (PR #43135): "Review" Claude terminals in sibling worktrees A and B, pinned to
  // accounts A and B. A hits its limit, the person works in B and the selection moves to B; at A's
  // reset A continues in its own pane on A, B is never touched, and automatic switching stays out.
  it('resumes sibling A on its own account after its reset, leaving B alone', async () => {
    vi.useFakeTimers()
    const T0 = Date.UTC(2026, 11, 21, 12)
    const A_RESET = T0 + HOUR
    vi.setSystemTime(T0)
    const settings = { claudeAccountPinsByWorktree: { 'repo::A': 'acct-a', 'repo::B': 'acct-b' } }
    let selected = 'acct-a'
    const reading = (accountId: string, usedPercent: number): ProviderRateLimits => ({
      provider: 'claude',
      session: { usedPercent, windowMinutes: 300, resetsAt: A_RESET, resetDescription: null },
      weekly: null,
      updatedAt: Date.now(),
      error: null,
      status: 'ok',
      usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
    })
    const readings = new Map([['acct-a', reading('acct-a', 100)]])
    let readingLanded = () => {}
    const service: ReturnType<PauseRuntime['usageRateLimits']> = {
      usageReadingAccount: () => ({ home: '', provenance: `profile:${selected}` }),
      cachedAccountUsage: () =>
        indexAccountUsageObservations(
          readings.get(selected),
          [...readings].map(([accountId, rateLimits]) => ({ accountId, rateLimits }))
        ),
      requestUsageReading: () => false,
      fetchInactiveClaudeAccountsOnOpen: async () => {},
      onUsageRevision: (l) => ((readingLanded = l), () => {})
    }
    let listener: (row: PauseEvent) => void = () => {}
    const sendTerminalAgentPrompt = vi.fn(async () => ({ accepted: true }))
    const detach = attachTerminalUsageLimitPauses(
      { subscribeEnrichedStatus: (l) => ((listener = l), () => {}) },
      {
        getTerminalHandleForPaneKey: (paneKey) => `handle:${paneKey}`,
        sendTerminalAgentPrompt,
        readSettings: () => settings,
        usageRateLimits: () => service
      }
    )

    listener(rateLimited(T0, 'repo::A'))
    await vi.advanceTimersByTimeAsync(60_000)
    // The person works in B, whose fresh reading has room, and the selection moves to B.
    listener(event('UserPromptSubmit', {}, 'repo::B'))
    listener(event('Stop', {}, 'repo::B'))
    readings.set('acct-b', reading('acct-b', 20))
    selected = 'acct-b'
    readingLanded()
    await vi.advanceTimersByTimeAsync(A_RESET - Date.now() - 1_000)
    expect(sendTerminalAgentPrompt).not.toHaveBeenCalled()

    readings.set('acct-a', reading('acct-a', 0))
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(sendTerminalAgentPrompt).toHaveBeenCalledTimes(1)
    expect(sendTerminalAgentPrompt).toHaveBeenCalledWith(
      'handle:repo::A:leaf',
      'continue',
      expect.anything()
    )
    detach()

    // Automatic switching neither switches for nor moves a pinned pane; unpinned C still can.
    const pane = (worktreeId: string) => ({
      agent: 'claude' as const,
      pty: { ...makePty(), worktreeId },
      paneKey: `${worktreeId}:leaf`,
      session: null
    })
    const terminal: AutomaticSwitchTerminalAdapter = {
      agents: ['claude'],
      resumes: true,
      hostAccount: () => selected,
      paneAccount: () => undefined,
      limit: () => ({ resetsAt: A_RESET }),
      panes: async () => [pane('repo::A'), pane('repo::C')]
    }
    const adapter = withPinnedWorktrees({ provider: 'claude', terminal }, () => settings, {
      ptysById: new Map()
    })
    expect(adapter.excludesWorkspace?.('repo::A')).toBe(true)
    expect(adapter.excludesWorkspace?.('repo::C')).toBe(false)
    expect(adapter.terminal?.limit?.(makeRow({ worktreeId: 'repo::A' }), T0)).toBeNull()
    expect(adapter.terminal?.limit?.(makeRow({ worktreeId: 'repo::C' }), T0)).not.toBeNull()
    const movable = await adapter.terminal?.panes()
    expect(movable?.map((p) => p.pty.worktreeId)).toEqual(['repo::C'])
  })
})
