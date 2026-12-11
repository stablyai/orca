import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { NestedRepositoryGroupSection } from './NestedRepositoryGroupSection'
import type { NestedRepositoryGroup } from './nested-repository-scan'

const entries: GitStatusEntry[] = [
  { path: 'src/app.ts', status: 'modified', area: 'unstaged', added: 3, removed: 1 },
  { path: 'src/notes/new file.ts', status: 'untracked', area: 'untracked' },
  { path: 'src/removed.ts', status: 'deleted', area: 'unstaged' },
  { path: 'src/staged.ts', status: 'modified', area: 'staged', added: 1, removed: 0 }
]

const group: NestedRepositoryGroup = {
  repository: {
    path: 'F:/demo/packages/demo',
    relativePath: 'packages/demo',
    displayName: 'demo',
    depth: 1
  },
  entries,
  stagedCount: 1,
  pendingCount: 3,
  discardableCount: 3,
  branch: 'main',
  error: null,
  didHitLimit: false
}

export const actions = defineFixture({
  width: 380,
  render: () => (
    <NestedRepositoryGroupSection
      worktreeId="fixture-workspace"
      group={group}
      statusEntries={entries}
      isCollapsed={false}
      isExpanded={false}
      entriesPerRepositoryLimit={40}
      viewMode="list"
      filterActive={false}
      selectedKeys={new Set()}
      expandedSubmoduleKeys={new Set()}
      submoduleStates={{}}
      collapsedTreeDirs={new Set()}
      onToggleTreeDir={() => {}}
      onToggleRepository={() => {}}
      onToggleAllEntries={() => {}}
      onSelectEntry={() => {}}
      onOpenEntry={() => {}}
      onIndex={() => {}}
      onDiscardEntry={() => {}}
      onDiscardRepository={() => {}}
      onResolveConflict={() => {}}
      onContextMenu={() => {}}
      onToggleSubmodule={() => {}}
      onRequestDiscardPaths={() => {}}
      onCommit={async () => ({ success: true })}
      onPush={async () => {}}
      onGenerateCommitMessage={async () => ({ success: false, error: 'not configured' })}
      onCancelGenerateCommitMessage={async () => {}}
    />
  ),
  // Focus reveals the hover-only header and row actions so the shot captures them.
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label="Discard all"]')?.focus()
  }
})
