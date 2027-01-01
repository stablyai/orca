import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { CreatedWorktreeResult } from '@/store/slices/worktrees/create/worktree-create-payload'
import type { WorktreeCreationRequest } from './pending-worktree-creation'
import { launchCreatedWorktreeInWindow } from './worktree-creation-flow-launch'

const mocks = vi.hoisted(() => ({
  launchStructured: vi.fn(),
  complete: vi.fn(),
  seedBackground: vi.fn(),
  watchAgentStart: vi.fn()
}))

vi.mock('@/lib/workspace/creation/worktree-creation-structured-session', () => ({
  launchStructuredWorktreeSession: mocks.launchStructured
}))
vi.mock('@/lib/workspace/creation/worktree-creation-completion', () => ({
  completeWorktreeCreation: mocks.complete
}))
vi.mock('@/lib/workspace/creation/worktree-creation-background-mount', () => ({
  seedBackgroundWorktreeCreationTerminals: mocks.seedBackground
}))
vi.mock('@/lib/workspace/creation/worktree-creation-host-agent-launch', () => ({
  windowStartupAfterCreate: () => ({ agent: 'claude', terminalOptions: {} })
}))
vi.mock('@/lib/workspace/creation/worktree-creation-agent-terminal-start', () => ({
  watchSeededAgentTerminalStart: mocks.watchAgentStart
}))

const WT_ID = 'repo-1::/repo/feature'
const request: WorktreeCreationRequest = {
  repoId: 'repo-1',
  name: 'feature',
  setupDecision: 'skip',
  agent: 'claude',
  agentLaunchRoute: 'structured-native-chat',
  pendingFirstAgentMessageRename: false,
  note: '',
  startupPlan: null,
  quickPrompt: '',
  quickTelemetry: null
}
const result = {
  worktree: makeWorktree({ id: WT_ID, repoId: 'repo-1', path: '/repo/feature' })
} as CreatedWorktreeResult

afterEach(() => {
  mocks.launchStructured.mockReset()
  mocks.complete.mockReset().mockResolvedValue(undefined)
  mocks.seedBackground.mockReset().mockReturnValue(null)
  mocks.watchAgentStart.mockReset().mockResolvedValue(true)
  vi.restoreAllMocks()
})

describe('launchCreatedWorktreeInWindow hand-over gate', () => {
  it('reports the launch incomplete when the structured session throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.launchStructured.mockRejectedValue(new Error('session refused'))
    const outcome = await launchCreatedWorktreeInWindow({
      creationId: 'creation-1',
      request,
      result,
      shouldActivateOnCompletion: true
    })
    expect(outcome).toEqual({ ok: true, completed: false, agent: 'claude' })
    expect(mocks.complete).toHaveBeenCalledTimes(1)
  })

  it('reports the launch complete when the structured session opens', async () => {
    mocks.launchStructured.mockResolvedValue({
      accepted: true,
      cancelled: false,
      started: true,
      activation: false,
      primaryTabId: null
    })
    const outcome = await launchCreatedWorktreeInWindow({
      creationId: 'creation-2',
      request,
      result,
      shouldActivateOnCompletion: true
    })
    expect(outcome).toEqual({ ok: true, completed: true, agent: 'claude' })
    expect(mocks.complete).toHaveBeenCalledTimes(1)
  })

  it('reports the launch incomplete when the structured session settles without starting', async () => {
    mocks.launchStructured.mockResolvedValue({
      accepted: true,
      cancelled: false,
      started: false,
      activation: false,
      primaryTabId: null
    })
    const outcome = await launchCreatedWorktreeInWindow({
      creationId: 'creation-3',
      request,
      result,
      shouldActivateOnCompletion: true
    })
    expect(outcome).toEqual({ ok: true, completed: false, agent: 'claude' })
    expect(mocks.complete).toHaveBeenCalledTimes(1)
  })

  it('reports the launch incomplete when a host-planned start has no terminal receipt', async () => {
    const outcome = await launchCreatedWorktreeInWindow({
      creationId: 'creation-4',
      request: { ...request, agentLaunchRoute: 'terminal-tui' },
      result: { ...result, hostPlannedStartup: true },
      shouldActivateOnCompletion: false
    })
    expect(outcome).toEqual({
      ok: true,
      completed: false,
      agent: 'claude',
      handOverHint: true
    })
    expect(mocks.complete).toHaveBeenCalledTimes(1)
  })

  it('reports the launch complete when a host-planned start has a terminal receipt', async () => {
    const outcome = await launchCreatedWorktreeInWindow({
      creationId: 'creation-5',
      request: { ...request, agentLaunchRoute: 'terminal-tui' },
      result: {
        ...result,
        hostPlannedStartup: true,
        startupTerminal: { spawned: true, tabId: 'tab-1' }
      },
      shouldActivateOnCompletion: false
    })
    expect(outcome).toEqual({ ok: true, completed: true, agent: 'claude' })
  })

  it('uses the agent the structured launch froze, not the pre-wait pick', async () => {
    mocks.launchStructured.mockResolvedValue({
      accepted: true,
      cancelled: false,
      started: true,
      agent: 'codex',
      activation: false,
      primaryTabId: null
    })
    const outcome = await launchCreatedWorktreeInWindow({
      creationId: 'creation-6',
      request,
      result,
      shouldActivateOnCompletion: true
    })
    expect(outcome).toEqual({ ok: true, completed: true, agent: 'codex' })
  })

  it('does not mark the terminal-tui launch complete until the seeded agent terminal spawns', async () => {
    const spawned = Promise.withResolvers<boolean>()
    mocks.watchAgentStart.mockReturnValue(spawned.promise)
    const pending = launchCreatedWorktreeInWindow({
      creationId: 'creation-7',
      request: { ...request, agentLaunchRoute: 'terminal-tui' },
      result,
      shouldActivateOnCompletion: true
    })
    let settled = false
    void pending.then(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).toBe(false)
    spawned.resolve(true)
    expect(await pending).toEqual({ ok: true, completed: true, agent: 'claude' })
    expect(mocks.watchAgentStart).toHaveBeenCalledWith(WT_ID, 'claude')
  })

  it('skips completion and offers the hint when the seeded agent terminal never spawns', async () => {
    mocks.watchAgentStart.mockResolvedValue(false)
    const outcome = await launchCreatedWorktreeInWindow({
      creationId: 'creation-8',
      request: { ...request, agentLaunchRoute: 'terminal-tui' },
      result,
      shouldActivateOnCompletion: true
    })
    expect(outcome).toEqual({
      ok: true,
      completed: false,
      agent: 'claude',
      handOverHint: true
    })
  })
})
