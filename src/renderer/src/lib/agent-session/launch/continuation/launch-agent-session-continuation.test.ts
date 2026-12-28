import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { AgentTabLaunchOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import type { StructuredAgentLaunchSettlement } from '@/lib/agent-session/launch/continuation/structured-agent-launch-settlement'
import { launchAgentSessionContinuation } from './launch-agent-session-continuation'

const { callStructured, launchNewTab, detectAgents, feedSnapshot } = vi.hoisted(() => ({
  callStructured: vi.fn(),
  launchNewTab: vi.fn<() => AgentTabLaunchOutcome>(),
  detectAgents: vi.fn(),
  feedSnapshot: new Map<
    string,
    Pick<AgentSessionStatusSummary, 'sessionId' | 'usageLimitContinue'>
  >()
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: callStructured
}))
vi.mock('@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab', () => ({
  launchAgentInNewTabWithOutcome: launchNewTab
}))
vi.mock('@/lib/agent-session/launch/inventory/agent-detection-target-inventory', () => ({
  ensureDetectedAgentsForWorktree: detectAgents
}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => ({
    getSnapshot: () => feedSnapshot
  })
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program-acquisition', () => ({
  AgentLaunchChoiceCancelled: class extends Error {},
  acquireAgentLaunchChoices: async (_workspace: unknown, detect: () => Promise<string[]>) => {
    const detected = await detect()
    return { detected, offered: detected }
  }
}))

const LOCAL_TARGET = { kind: 'local' as const }
const RESET_AT = 1_735_400_000_000
const LATER_RESET_AT = 1_735_400_060_000

const baseArgs = (signal?: AbortSignal, resetsAt?: number) => ({
  agent: 'claude' as const,
  prompt: 'Continue this work.',
  worktreeId: 'wt-1',
  launchSource: 'native_chat' as const,
  launchChoice: { agent: 'claude' as const, route: 'structured-native-chat' as const },
  replacedSessionId: 'agy-1',
  cancelUsageLimitContinue: {
    target: LOCAL_TARGET,
    sessionId: 'agy-1',
    turnItemId: 'turn-1',
    ...(resetsAt !== undefined ? { resetsAt } : {})
  },
  signal
})

beforeEach(() => {
  feedSnapshot.clear()
  detectAgents.mockResolvedValue(['claude'])
  callStructured.mockResolvedValue({ ok: true })
})

afterEach(() => {
  callStructured.mockReset()
  launchNewTab.mockReset()
  detectAgents.mockReset()
  feedSnapshot.clear()
})

it('cancels source usage-limit auto-continue when host-published handoff settles after dialog abort', async () => {
  const settlement = Promise.withResolvers<StructuredAgentLaunchSettlement>()
  const abort = new AbortController()
  launchNewTab.mockReturnValue({
    surface: { kind: 'host-published' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: settlement.promise
  })

  const pending = launchAgentSessionContinuation(baseArgs(abort.signal, RESET_AT))
  await vi.waitFor(() => expect(launchNewTab).toHaveBeenCalledTimes(1))

  // Activating the new tab hides the source chat and unmounts the dialog before settlement resolves.
  abort.abort()
  settlement.resolve({ kind: 'structured', sessionId: 'claude-2' })

  await expect(pending).resolves.toBe(true)
  expect(callStructured).toHaveBeenCalledTimes(1)
  expect(callStructured).toHaveBeenCalledWith(
    LOCAL_TARGET,
    'agentSession.cancelUsageLimitContinue',
    {
      sessionId: 'agy-1',
      turnItemId: 'turn-1',
      resetsAt: RESET_AT
    }
  )
})

it('cancels only on confirmed launches and ignores visibility-unknown, failed, cancelled, or failed terminal starts', async () => {
  const unknownHost = Promise.withResolvers<StructuredAgentLaunchSettlement>()
  launchNewTab.mockReturnValueOnce({
    surface: { kind: 'host-published' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: unknownHost.promise
  })
  const unknownHostLaunch = launchAgentSessionContinuation(baseArgs(undefined, RESET_AT))
  await vi.waitFor(() => expect(launchNewTab).toHaveBeenCalledTimes(1))
  unknownHost.resolve({ kind: 'visibility-unknown', sessionId: 'claude-u1' })
  await expect(unknownHostLaunch).resolves.toBe(true)

  const unknownLocal = Promise.withResolvers<StructuredAgentLaunchSettlement>()
  launchNewTab.mockReturnValueOnce({
    surface: { kind: 'local-chat', tabId: 'tab-u2' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: unknownLocal.promise
  })
  await expect(launchAgentSessionContinuation(baseArgs(undefined, RESET_AT))).resolves.toBe(true)
  unknownLocal.resolve({ kind: 'visibility-unknown', sessionId: 'claude-u2' })
  await Promise.resolve()

  const failedHost = Promise.withResolvers<StructuredAgentLaunchSettlement>()
  launchNewTab.mockReturnValueOnce({
    surface: { kind: 'host-published' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: failedHost.promise
  })
  const failedLaunch = launchAgentSessionContinuation(baseArgs(undefined, RESET_AT))
  await vi.waitFor(() => expect(launchNewTab).toHaveBeenCalledTimes(3))
  failedHost.resolve({ kind: 'failed', error: new Error('create failed') })
  await expect(failedLaunch).resolves.toBe(false)

  const cancelledLocal = Promise.withResolvers<StructuredAgentLaunchSettlement>()
  launchNewTab.mockReturnValueOnce({
    surface: { kind: 'local-chat', tabId: 'tab-2' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: cancelledLocal.promise
  })
  await expect(launchAgentSessionContinuation(baseArgs(undefined, RESET_AT))).resolves.toBe(true)
  cancelledLocal.resolve({ kind: 'cancelled', sessionId: null })
  await Promise.resolve()

  launchNewTab.mockReturnValueOnce({
    surface: { kind: 'local-terminal', tabId: 'term-failed' },
    pasteDraftAfterLaunch: true,
    promptDeliveryResult: Promise.resolve({ delivered: false, failureNotified: true })
  })
  await expect(launchAgentSessionContinuation(baseArgs(undefined, RESET_AT))).resolves.toBe(true)
  await Promise.resolve()

  // Declined chat falling back to a local terminal whose PTY startup/delivery fails must not cancel.
  const failedFallbackSettlement = Promise.withResolvers<StructuredAgentLaunchSettlement>()
  const failedFallbackDelivery = Promise.withResolvers<{
    delivered: boolean
    failureNotified: boolean
  }>()
  launchNewTab.mockReturnValueOnce({
    surface: { kind: 'host-published' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: failedFallbackSettlement.promise,
    promptDeliveryResult: failedFallbackDelivery.promise
  })
  const failedFallbackLaunch = launchAgentSessionContinuation(baseArgs(undefined, RESET_AT))
  await vi.waitFor(() => expect(launchNewTab).toHaveBeenCalledTimes(6))
  failedFallbackSettlement.resolve({ kind: 'terminal' })
  await expect(failedFallbackLaunch).resolves.toBe(true)
  failedFallbackDelivery.resolve({ delivered: false, failureNotified: true })
  await Promise.resolve()

  const preLaunchAbort = new AbortController()
  detectAgents.mockImplementationOnce(async () => {
    preLaunchAbort.abort()
    return ['claude']
  })
  await expect(
    launchAgentSessionContinuation(baseArgs(preLaunchAbort.signal, RESET_AT))
  ).resolves.toBe(false)

  // Assert zero cancellations before the positive case so negative/positive errors cannot mask each other.
  expect(callStructured).toHaveBeenCalledTimes(0)

  // Declined chat falling back to a local terminal cancels only after delayed delivery confirms startup.
  const confirmedTerminal = Promise.withResolvers<StructuredAgentLaunchSettlement>()
  const confirmedDelivery = Promise.withResolvers<{
    delivered: boolean
    failureNotified: boolean
  }>()
  launchNewTab.mockReturnValueOnce({
    surface: { kind: 'host-published' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: confirmedTerminal.promise,
    promptDeliveryResult: confirmedDelivery.promise
  })
  const terminalLaunch = launchAgentSessionContinuation(baseArgs(undefined, RESET_AT))
  await vi.waitFor(() => expect(launchNewTab).toHaveBeenCalledTimes(7))
  confirmedTerminal.resolve({ kind: 'terminal' })
  await expect(terminalLaunch).resolves.toBe(true)
  expect(callStructured).toHaveBeenCalledTimes(0)

  confirmedDelivery.resolve({ delivered: true, failureNotified: false })
  await Promise.resolve()
  expect(callStructured).toHaveBeenCalledTimes(1)
  expect(callStructured).toHaveBeenCalledWith(
    LOCAL_TARGET,
    'agentSession.cancelUsageLimitContinue',
    {
      sessionId: 'agy-1',
      turnItemId: 'turn-1',
      resetsAt: RESET_AT
    }
  )
})

it('reads live reset time, falls back to wildcard 0, and preserves terminal failed state', async () => {
  const withLateReset = Promise.withResolvers<StructuredAgentLaunchSettlement>()
  launchNewTab.mockReturnValueOnce({
    surface: { kind: 'host-published' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: withLateReset.promise
  })
  const first = launchAgentSessionContinuation(baseArgs())
  await vi.waitFor(() => expect(launchNewTab).toHaveBeenCalledTimes(1))
  feedSnapshot.set('agy-1', {
    sessionId: 'agy-1',
    usageLimitContinue: { turnItemId: 'turn-1', resetsAt: LATER_RESET_AT, state: 'scheduled' }
  })
  withLateReset.resolve({ kind: 'structured', sessionId: 'claude-2' })
  await expect(first).resolves.toBe(true)

  feedSnapshot.clear()
  const stillUnknown = Promise.withResolvers<StructuredAgentLaunchSettlement>()
  launchNewTab.mockReturnValueOnce({
    surface: { kind: 'host-published' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: stillUnknown.promise
  })
  const second = launchAgentSessionContinuation(baseArgs())
  await vi.waitFor(() => expect(launchNewTab).toHaveBeenCalledTimes(2))
  stillUnknown.resolve({ kind: 'structured', sessionId: 'claude-3' })
  await expect(second).resolves.toBe(true)

  // A terminal failed auto-continue must not be overwritten with cancelled.
  feedSnapshot.set('agy-1', {
    sessionId: 'agy-1',
    usageLimitContinue: { turnItemId: 'turn-1', resetsAt: LATER_RESET_AT, state: 'failed' }
  })
  const alreadyFailed = Promise.withResolvers<StructuredAgentLaunchSettlement>()
  launchNewTab.mockReturnValueOnce({
    surface: { kind: 'host-published' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: alreadyFailed.promise
  })
  const third = launchAgentSessionContinuation(baseArgs(undefined, LATER_RESET_AT))
  await vi.waitFor(() => expect(launchNewTab).toHaveBeenCalledTimes(3))
  alreadyFailed.resolve({ kind: 'structured', sessionId: 'claude-4' })
  await expect(third).resolves.toBe(true)

  expect(callStructured).toHaveBeenCalledTimes(2)
  expect(callStructured).toHaveBeenNthCalledWith(
    1,
    LOCAL_TARGET,
    'agentSession.cancelUsageLimitContinue',
    { sessionId: 'agy-1', turnItemId: 'turn-1', resetsAt: LATER_RESET_AT }
  )
  expect(callStructured).toHaveBeenNthCalledWith(
    2,
    LOCAL_TARGET,
    'agentSession.cancelUsageLimitContinue',
    { sessionId: 'agy-1', turnItemId: 'turn-1', resetsAt: 0 }
  )
})
