import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { compactWorkspaceSpaceItems } from '../../../../../../shared/workspace-disk-space/workspace-space-compaction'
import type {
  WorkspaceSpaceItem,
  WorkspaceSpaceWorktree
} from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import { WorkspaceSpaceBreakdownList } from './workspace-space-breakdown-list'

const MB = 1024 ** 2
const SCANNED_AT = Date.UTC(2026, 10, 5, 9, 30)
const WORKSPACE_PATH = '/Users/dev/code/acme'

const ITEMS = Array.from({ length: 49 }, (_, index): WorkspaceSpaceItem => {
  const name = `package-${String(index + 1).padStart(2, '0')}`
  return {
    name,
    path: `${WORKSPACE_PATH}/${name}`,
    kind: 'directory',
    sizeBytes: (49 - index) * MB
  }
})
const SIZE_BYTES = ITEMS.reduce((sum, item) => sum + item.sizeBytes, 0)

const WORKTREE: WorkspaceSpaceWorktree = {
  worktreeId: `repo-acme::${WORKSPACE_PATH}`,
  repoId: 'repo-acme',
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  repoDisplayName: 'acme',
  repoPath: WORKSPACE_PATH,
  displayName: '49-items',
  path: WORKSPACE_PATH,
  branch: 'main',
  isMainWorktree: true,
  isRemote: false,
  isSparse: false,
  canDelete: false,
  lastActivityAt: SCANNED_AT,
  status: 'ok',
  error: null,
  scannedAt: SCANNED_AT,
  sizeBytes: SIZE_BYTES,
  reclaimableBytes: 0,
  skippedEntryCount: 0,
  ...compactWorkspaceSpaceItems(ITEMS)
}

export const folderDetails49Items = defineFixture({
  width: 360,
  render: () => (
    <div className="h-[760px] bg-background p-3">
      <div className="h-64">
        <WorkspaceSpaceBreakdownList worktree={WORKTREE} isScanning={false} />
      </div>
    </div>
  ),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')?.click()
    await new Promise(requestAnimationFrame)
    const list = document.querySelector('[role="dialog"] .overflow-y-auto')
    list?.scrollTo({ top: list.scrollHeight })
  }
})
