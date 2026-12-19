import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import type { PendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { openBotSession } from './bot-session-open'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => ({}),
  callRuntimeRpcResponse: async () => ({ ok: true, result: {} })
}))

const HOME = 'folder:home-1'

/** A VM build sheet over the bot's Home, the workspace selected before the build started. */
const building: PendingWorktreeCreation = {
  creationId: 'vm-build',
  phase: 'creating',
  status: 'creating',
  startedAt: 1,
  indeterminate: false,
  loaderVisible: true,
  request: {
    repoId: 'repo-1',
    name: 'vm',
    setupDecision: 'skip',
    pendingFirstAgentMessageRename: false,
    note: '',
    startupPlan: null,
    quickPrompt: '',
    quickTelemetry: null,
    agent: null
  }
}

function openChat(sessionId: string): string {
  return useAppStore.getState().createUnifiedTab(HOME, 'agent-session', {
    placementFixed: true,
    entityId: sessionId,
    agentSessionAgent: 'codex'
  }).id
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

/** Selects the bot's Home on the host that runs the bot. */
function showHome(hostId: ExecutionHostId): void {
  useAppStore.setState({
    fetchFolderWorkspaces: async () => {},
    folderWorkspaces: [makeFolderWorkspace({ id: 'home-1', executionHostId: hostId })]
  })
  useAppStore.getState().setActiveFolderWorkspace('home-1')
}

function showBuildSheet(): void {
  useAppStore.setState({
    activeView: 'terminal',
    activePendingCreationId: building.creationId,
    pendingWorktreeCreations: { [building.creationId]: building }
  })
}

// Why: these fixtures seed tabs into one pane; keep them clear of lone-pane placement.
describe('opening a bot chat over a VM build sheet', () => {
  it.each<[string, ExecutionHostId, string]>([
    ['the chat focused under the sheet', 'local', 'chat-1'],
    ['another open chat in the same Home', 'local', 'chat-2'],
    ["a server bot's chat focused under the sheet", 'runtime:env-1', 'chat-1']
  ])('leaves the sheet for %s and keeps the build', async (_case, hostId, sessionId) => {
    showHome(hostId)
    openChat('chat-2')
    openChat('chat-1')
    showBuildSheet()
    expect(selectWorktreeCreationSurfaceShown(useAppStore.getState())).toBe(true)

    openBotSession({ id: 'bot-1', folderWorkspaceId: 'home-1', hostId }, sessionId)
    await vi.waitFor(() => expect(useAppStore.getState().activePendingCreationId).toBeNull())

    const state = useAppStore.getState()
    expect(state.activeWorktreeId).toBe(HOME)
    expect(selectFocusedChatTab(state, HOME)?.entityId).toBe(sessionId)
    expect(state.pendingWorktreeCreations[building.creationId]).toBe(building)
  })
})
