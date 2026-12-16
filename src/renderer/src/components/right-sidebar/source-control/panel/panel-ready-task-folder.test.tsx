// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SourceControlPanelReadyProps } from './panel-props'

const mocks = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(),
  setChangeScope: vi.fn(),
  graphSupport: { support: false as boolean | null, settled: true }
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))
vi.mock('./panel-content', () => ({
  SourceControlPanelContent: () => <div>single-repo view</div>
}))
vi.mock('./header-toolbar', () => ({ SourceControlHeaderToolbar: () => null }))
vi.mock('./panel-dialogs', () => ({ SourceControlPanelDialogs: () => null }))
vi.mock('./ProjectSecretsMissingBanner', () => ({ ProjectSecretsMissingBanner: () => null }))
vi.mock('./TaskFolderPrStatusBadge', () => ({ TaskFolderPrStatusBadge: () => null }))
vi.mock('../sync/git-graph-open-button', () => ({
  GitGraphOpenButton: () => null,
  useGitGraphSupport: () => mocks.graphSupport
}))
vi.mock('../../../wsl-host-stopped/use-stopped-wsl-host', () => ({
  useWslHostReadOutage: () => null
}))
vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: () => 'Ubuntu-22.04'
}))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) => selector({})
}))

import { TooltipProvider } from '@/components/ui/tooltip'
import { SourceControlPanelReady } from './panel-ready'

const ROOT = '/home/dev/orca/workspaces/test-work'
const member = (name: string) => ({
  memberId: name,
  displayName: name,
  kind: 'git' as const,
  sourcePath: `/home/dev/src/${name}`,
  checkoutPath: `${ROOT}/${name}`,
  relativePath: name
})
const activeWorktree = {
  id: `app::${ROOT}/app`,
  hostId: 'runtime:wsl-env',
  repoId: 'app',
  path: `${ROOT}/app`,
  taskFolderRoot: ROOT,
  taskFolderMembers: [member('app'), member('api')]
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: panel-ready reads only these fields; its children are mocked.
const props = {
  activeRepo: { id: 'app' },
  activeWorktree,
  currentWorktreeId: activeWorktree.id,
  worktreePath: activeWorktree.path,
  model: {
    selectedKeys: new Set(),
    filterQuery: '',
    diffCommentCount: 0,
    scope: null,
    changeScope: { kind: 'all' },
    isGitHistoryVisible: false,
    setChangeScope: mocks.setChangeScope
  }
} as unknown as SourceControlPanelReadyProps

describe("a Git-rooted Task Folder's Source Control when the unified read never worked", () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  // Before the unified view, this workspace had working single-repo Source Control on every host.
  it.each([
    ['an older host', Object.assign(new Error('Unknown method'), { code: 'method_not_found' })],
    ['a refused first read', Object.assign(new Error('not available'), { code: 'forbidden' })]
  ])('keeps the single-repo view for %s', async (_case, error) => {
    mocks.callRuntimeRpc.mockRejectedValue(error)
    render(
      <TooltipProvider>
        <SourceControlPanelReady {...props} />
      </TooltipProvider>
    )

    await screen.findByText('single-repo view')
  })

  it('returns to All changes when graph support is lost for a graph-picked commit', async () => {
    mocks.setChangeScope.mockClear()
    const graphPickedProps = {
      ...props,
      model: {
        ...props.model,
        isGitHistoryVisible: true,
        changeScope: {
          kind: 'commit',
          commit: { id: 'c1', parentIds: [], subject: 'c1', message: 'c1' },
          pickedBaseOid: null,
          pickedFromBranchPage: false,
          pickedFromGraphPage: true
        }
      }
    } as unknown as SourceControlPanelReadyProps
    render(
      <TooltipProvider>
        <SourceControlPanelReady {...graphPickedProps} />
      </TooltipProvider>
    )

    await waitFor(() => expect(mocks.setChangeScope).toHaveBeenCalledWith({ kind: 'all' }))
  })
})
