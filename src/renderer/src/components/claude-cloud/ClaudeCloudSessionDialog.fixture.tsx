import { defineFixture } from '../../component-fixtures/component-fixture'
import ClaudeCloudSessionDialog from './ClaudeCloudSessionDialog'

const WORKTREE_ID = 'fixture-repo::/fixture/workspace'
const openDialog = {
  activeModal: 'claude-cloud-session' as const,
  modalData: { worktreeId: WORKTREE_ID }
}

export const pushedBranch = defineFixture({
  width: 640,
  store: openDialog,
  render: () => (
    <div className="h-[420px]">
      <ClaudeCloudSessionDialog />
    </div>
  )
})

export const unpushedBranch = defineFixture({
  width: 640,
  store: {
    ...openDialog,
    remoteStatusesByWorktree: { [WORKTREE_ID]: { hasUpstream: false, ahead: 0, behind: 0 } }
  },
  render: pushedBranch.render
})
