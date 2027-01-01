import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { CreatedWorktreeResult } from '@/store/slices/worktrees/create/worktree-create-payload'
import type { WorktreeCreationRequest } from './pending-worktree-creation'
import { launchCreatedWorktreeInWindow } from './worktree-creation-flow-launch'

const mocks = vi.hoisted(() => ({
  launchStructured: vi.fn(),
  complete: vi.fn(),
  seedBackground: vi.fn()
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
    expect(outcome).toEqual({ ok: true, completed: false })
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
    expect(outcome).toEqual({ ok: true, completed: true })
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
    expect(outcome).toEqual({ ok: true, completed: false })
    expect(mocks.complete).toHaveBeenCalledTimes(1)
  })

  it('reports the launch incomplete when a host-planned start has no terminal receipt', async () => {
    const outcome = await launchCreatedWorktreeInWindow({
      creationId: 'creation-4',
      request: { ...request, agentLaunchRoute: 'terminal-tui' },
      result: { ...result, hostPlannedStartup: true },
      shouldActivateOnCompletion: false
    })
    expect(outcome).toEqual({ ok: true, completed: false })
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
    expect(outcome).toEqual({ ok: true, completed: true })
  })
})
