import { expect, it, vi } from 'vitest'
import type { AgentTabLaunchOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import type { StructuredAgentLaunchSettlement } from '@/lib/agent-session/launch/continuation/structured-agent-launch-settlement'
import { launchAgentSessionContinuation } from './launch-agent-session-continuation'

const { callStructured, launchNewTab } = vi.hoisted(() => ({
  callStructured: vi.fn(async () => ({ ok: true })),
  launchNewTab: vi.fn<() => AgentTabLaunchOutcome>()
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: callStructured
}))
vi.mock('@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab', () => ({
  launchAgentInNewTabWithOutcome: launchNewTab
}))
vi.mock('@/lib/agent-session/launch/inventory/agent-detection-target-inventory', () => ({
  ensureDetectedAgentsForWorktree: async () => ['claude']
}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => ({ getSnapshot: () => new Map() })
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program-acquisition', () => ({
  AgentLaunchChoiceCancelled: class extends Error {},
  acquireAgentLaunchChoices: async (_workspace: unknown, detect: () => Promise<string[]>) => {
    const detected = await detect()
    return { detected, offered: detected }
  }
}))

const LOCAL_TARGET = { kind: 'local' as const }
const CUT = { sessionId: 'agy-1', turnItemId: 'turn-1', resetsAt: 1_735_400_000_000 }

/** The new tab opens before its host answers, which hides the old chat and aborts its dialog. */
async function handOffWithDialogClosed(delivered: boolean): Promise<void> {
  callStructured.mockClear()
  launchNewTab.mockClear()
  const settlement = Promise.withResolvers<StructuredAgentLaunchSettlement>()
  const dialog = new AbortController()
  launchNewTab.mockReturnValue({
    surface: { kind: 'host-published' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: settlement.promise,
    promptDeliveryResult: Promise.resolve({ delivered, failureNotified: !delivered })
  })
  const launched = launchAgentSessionContinuation({
    agent: 'claude',
    prompt: 'Continue this work.',
    worktreeId: 'wt-1',
    launchSource: 'native_chat',
    launchChoice: { agent: 'claude', route: 'structured-native-chat' },
    cancelUsageLimitContinue: { target: LOCAL_TARGET, ...CUT },
    signal: dialog.signal
  })
  await vi.waitFor(() => expect(launchNewTab).toHaveBeenCalledTimes(1))
  dialog.abort()
  settlement.resolve({ kind: 'structured', sessionId: 'claude-2' })
  await expect(launched).resolves.toBe(true)
}

it('cancels the old chat auto-continue when its dialog closed before the new chat settled', async () => {
  await handOffWithDialogClosed(true)
  expect(callStructured.mock.calls).toEqual([
    [LOCAL_TARGET, 'agentSession.cancelUsageLimitContinue', CUT]
  ])
})

it('keeps the old chat auto-continue when the new chat never got its context', async () => {
  await handOffWithDialogClosed(false)
  expect(callStructured).not.toHaveBeenCalled()
})
