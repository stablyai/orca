import { beforeEach, expect, it, vi } from 'vitest'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'

type Preferences = { defaultTuiAgent?: TuiAgent | null; disabledTuiAgents?: TuiAgent[] }
const noPreferences = vi.hoisted((): Preferences => ({}))
const host = vi.hoisted(() => ({
  // What readAgentLaunchPreferencesForWorktree returns for the workspace's host.
  preferences: noPreferences,
  inherited: false,
  launch: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: host.toastError, warning: vi.fn() } }))
vi.mock('@/store/index', () => ({
  useAppStore: {
    // This computer's Agents settings: Gemini disabled.
    getState: () => ({
      settings: { defaultTuiAgent: 'codex', disabledTuiAgents: ['gemini'] },
      getKnownWorktreeById: () => undefined
    })
  }
}))
vi.mock('@/runtime/agent-launch-settings/use-host-agent-launch-preferences', () => ({
  readAgentLaunchPreferencesForWorktree: () => host.preferences
}))
vi.mock('@/runtime/agent-launch-settings/host-agent-launch-preferences-resource', () => ({
  isInheritedAgentLaunchPreferences: () => host.inherited
}))
vi.mock('@/lib/agent-session/launch/inventory/agent-detection-target-inventory', () => ({
  ensureDetectedAgentsForWorktree: vi.fn()
}))
vi.mock('../inventory/host-chat-program-acquisition', () => ({
  AgentLaunchChoiceCancelled: class extends Error {},
  acquireAgentLaunchChoices: vi.fn(async () => ({
    detected: ['claude', 'codex', 'gemini'],
    offered: ['claude', 'codex', 'gemini']
  }))
}))
vi.mock('@/lib/workspace/ownership/resolved-worktree-execution-host', () => ({
  getResolvedExecutionHostIdForWorktree: () => null
}))
vi.mock('@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab', () => ({
  launchAgentInNewTabWithOutcome: host.launch
}))

import { launchAgentSessionContinuation } from './launch-agent-session-continuation'

beforeEach(() => {
  host.inherited = false
  host.launch.mockReset().mockReturnValue({
    surface: { kind: 'local-chat', tabId: 'tab-1' },
    pasteDraftAfterLaunch: false
  })
  host.toastError.mockReset()
})

function handOffToGemini(): Promise<boolean> {
  return launchAgentSessionContinuation({
    agent: 'gemini',
    prompt: 'Continue the previous session.',
    worktreeId: 'repo::/srv/work/fix-login',
    launchChoice: { agent: 'gemini', route: 'terminal-tui' },
    launchSource: 'sidebar'
  })
}

it('hands off to an agent the paired server enables, though this computer disables it', async () => {
  host.preferences = { defaultTuiAgent: 'gemini', disabledTuiAgents: [] }

  await expect(handOffToGemini()).resolves.toBe(true)
  expect(host.launch).toHaveBeenCalledTimes(1)
  expect(host.toastError).not.toHaveBeenCalled()
})

it("refuses by this computer's settings while the server's are inherited, or for a local host", async () => {
  // An inherited host reads as empty preferences; a local host reads as this computer's.
  host.inherited = true
  host.preferences = { defaultTuiAgent: null, disabledTuiAgents: [] }
  await expect(handOffToGemini()).resolves.toBe(false)

  host.inherited = false
  host.preferences = { defaultTuiAgent: 'codex', disabledTuiAgents: ['gemini'] }
  await expect(handOffToGemini()).resolves.toBe(false)

  expect(host.launch).not.toHaveBeenCalled()
  expect(host.toastError).toHaveBeenCalledWith('Gemini is disabled in Agent settings.')
})
