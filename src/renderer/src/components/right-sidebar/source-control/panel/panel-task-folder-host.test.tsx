// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const state: {
    model: unknown
    capability: 'supported' | 'unsupported' | 'unknown'
    hostEntry: unknown
    callRuntimeRpc: ReturnType<typeof vi.fn>
    getMultiRepoStatus: ReturnType<typeof vi.fn>
  } = {
    model: null,
    capability: 'supported',
    hostEntry: undefined,
    callRuntimeRpc: vi.fn(),
    getMultiRepoStatus: vi.fn()
  }
  return state
})

vi.mock('./use-panel-model', () => ({
  useSourceControlPanelModel: () => mocks.model
}))
vi.mock('./panel-ready', () => ({ SourceControlPanelReady: () => null }))
vi.mock('./TaskFolderPrStatusBadge', () => ({
  TaskFolderPrStatusBadge: () => null
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: mocks.callRuntimeRpc
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: () => new Promise(() => {})
}))
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: (target: unknown) =>
    target ? mocks.capability : 'unknown'
}))
vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: () => 'Ubuntu-22.04'
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusViewSelector: (_id: unknown, select: (entry: unknown) => unknown) =>
    select(mocks.hostEntry)
}))
vi.mock('../../../wsl-host-stopped/use-stopped-wsl-host', () => ({
  useWslHostReadOutage: () => null
}))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) => selector({})
}))

import { TooltipProvider } from '@/components/ui/tooltip'
import { SourceControlPanel } from './panel'
import { TaskFolderUnifiedSourceControl } from './TaskFolderUnifiedSourceControl'

function renderPanel(): void {
  render(
    <TooltipProvider>
      <SourceControlPanel />
    </TooltipProvider>
  )
}

const SNAPSHOT = {
  workspaceRoot: '/home/dev/orca/workspaces/test-work',
  repositories: [
    {
      rootPath: '/home/dev/orca/workspaces/test-work/api',
      relativePath: 'api',
      displayName: 'api',
      branch: 'test-work',
      upstream: null,
      ahead: 0,
      behind: 0,
      changes: []
    }
  ],
  totalChangedFiles: 0,
  scannedAt: 1
}

function folderTaskModel(hostId: string) {
  return {
    activeRepo: { id: 'anchor', kind: 'folder' },
    isFolder: true,
    worktreePath: '/home/dev/orca/workspaces/test-work',
    activeWorktree: {
      id: 'anchor::/home/dev/orca/workspaces/test-work',
      hostId,
      taskFolderRoot: '/home/dev/orca/workspaces/test-work',
      taskFolderMembers: [
        {
          memberId: 'api',
          displayName: 'api',
          kind: 'git' as const,
          sourcePath: '/home/dev/src/api',
          checkoutPath: '/home/dev/orca/workspaces/test-work/api',
          relativePath: 'api'
        }
      ]
    }
  }
}

describe('Task Folder Source Control on the workspace host', () => {
  beforeEach(() => {
    mocks.capability = 'supported'
    mocks.hostEntry = undefined
    mocks.callRuntimeRpc.mockResolvedValue(SNAPSHOT)
    mocks.getMultiRepoStatus.mockResolvedValue(SNAPSHOT)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the projects bridge is read.
    window.api = {
      projects: { getMultiRepoStatus: mocks.getMultiRepoStatus }
    } as never
  })
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it("shows the unified panel for a WSL host's Task Folder and asks that host's runtime", async () => {
    mocks.model = folderTaskModel('runtime:wsl-env')
    renderPanel()

    await screen.findAllByText('api')
    expect(screen.queryByText('Source Control is only available for Git repositories')).toBeNull()
    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'wsl-env' },
      'git.taskFolderStatus',
      { worktree: 'id:anchor::/home/dev/orca/workspaces/test-work' },
      expect.anything()
    )
    expect(mocks.getMultiRepoStatus).not.toHaveBeenCalled()
  })

  it("keeps a local Task Folder on this app's IPC", async () => {
    mocks.model = folderTaskModel('local')
    renderPanel()

    await screen.findAllByText('api')
    expect(mocks.getMultiRepoStatus).toHaveBeenCalledWith({
      worktreeId: 'anchor::/home/dev/orca/workspaces/test-work',
      workspaceRoot: '/home/dev/orca/workspaces/test-work',
      explicitMembers: folderTaskModel('local').activeWorktree.taskFolderMembers,
      discoverNested: false
    })
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
  })

  // Both reviewed stalls: a host that went offline keeps its last verified status, and a support
  // check can fail or never settle. Neither may hold the panel; the read itself reports the host.
  it('reads a host whose support is unproven instead of waiting on it', async () => {
    mocks.capability = 'unknown'
    mocks.hostEntry = { status: { capabilities: [] }, checkedAt: 1 }
    mocks.callRuntimeRpc.mockRejectedValue(new Error('runtime_unavailable'))
    mocks.model = folderTaskModel('runtime:wsl-env')
    renderPanel()

    await screen.findByText('runtime_unavailable')
    expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(1)
  })

  it("asks for an Orca update when the host doesn't know the Task Folder RPCs", async () => {
    mocks.callRuntimeRpc.mockRejectedValue(
      Object.assign(new Error('Unknown method: git.taskFolderStatus'), { code: 'method_not_found' })
    )
    mocks.model = folderTaskModel('runtime:wsl-env')
    renderPanel()

    await screen.findByText(
      "Update Orca on Ubuntu-22.04 (and on the computer it's reached through) to see all of this Task Folder's repositories here"
    )
    expect(screen.queryByText('Unknown method: git.taskFolderStatus')).toBeNull()
  })

  it('keeps the last repositories but blocks commit after a refresh fails', async () => {
    mocks.callRuntimeRpc.mockResolvedValueOnce({
      ...SNAPSHOT,
      repositories: [
        {
          ...SNAPSHOT.repositories[0],
          changes: [
            {
              path: 'a.txt',
              indexStatus: ' ',
              worktreeStatus: 'M',
              staged: false,
              unstaged: true,
              untracked: false
            }
          ]
        }
      ]
    })
    mocks.callRuntimeRpc.mockRejectedValueOnce(new Error('request timed out'))
    mocks.model = folderTaskModel('runtime:wsl-env')
    renderPanel()
    const input = await screen.findByRole('textbox')
    await waitFor(() => expect(input).toHaveProperty('disabled', false))

    fireEvent.click(screen.getByRole('button', { name: 'Refresh repositories' }))

    await screen.findByText('request timed out')
    expect(screen.getAllByText('api').length).toBeGreaterThan(0)
    expect(input).toHaveProperty('disabled', true)
  })

  it('has no unified panel for a Task Folder on a direct SSH host', async () => {
    mocks.model = folderTaskModel('ssh:box')
    renderPanel()

    await screen.findByText('Source Control is only available for Git repositories')
    expect(screen.queryByText('All repos')).toBeNull()
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
    expect(mocks.getMultiRepoStatus).not.toHaveBeenCalled()
  })

  // A repo-backed Task Folder had working single-repo Source Control before the unified view.
  it.each([
    ['an older host', Object.assign(new Error('Unknown method'), { code: 'method_not_found' })],
    ['a first read that fails', new Error('runtime_unavailable')]
  ])('keeps the single-repo view for %s', async (_case, error) => {
    mocks.callRuntimeRpc.mockRejectedValue(error)
    const worktree = folderTaskModel('runtime:wsl-env').activeWorktree
    render(
      <TooltipProvider>
        <TaskFolderUnifiedSourceControl
          route={{
            target: { kind: 'environment', environmentId: 'wsl-env' },
            worktreeId: worktree.id,
            hostId: 'runtime:wsl-env'
          }}
          taskFolderRoot={worktree.taskFolderRoot}
          members={worktree.taskFolderMembers}
          anchorCheckoutPath="/home/dev/orca/workspaces/test-work/anchor"
          anchorContent={<div>single-repo view</div>}
        />
      </TooltipProvider>
    )

    await screen.findByText('single-repo view')
  })
})
