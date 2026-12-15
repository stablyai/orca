import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

type TabGroup = AppState['groupsByWorktree'][string][number]
type UnifiedTab = AppState['unifiedTabsByWorktree'][string][number]
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { selectVisibleDocumentWatches } from './editor-local-document-watch-targets'
const openFile = (
  overrides: Partial<OpenFile> & Pick<OpenFile, 'id' | 'filePath' | 'worktreeId'>
): OpenFile => ({
  relativePath: overrides.filePath,
  language: 'markdown',
  isDirty: false,
  mode: 'edit',
  ...overrides
})

const makeLayout = (
  groups: { id: string; activeEntityId: string | null; entityIds: string[] }[]
): { groups: TabGroup[]; tabs: UnifiedTab[] } => {
  const tabs: UnifiedTab[] = []
  const tabGroups: TabGroup[] = groups.map((group) => {
    const tabOrder: string[] = []
    let activeTabId: string | null = null
    for (const entityId of group.entityIds) {
      const tabId = `tab:${group.id}:${entityId}`
      tabOrder.push(tabId)
      if (entityId === group.activeEntityId) {
        activeTabId = tabId
      }
      tabs.push({
        id: tabId,
        entityId,
        groupId: group.id,
        worktreeId: '',
        contentType: 'editor',
        label: entityId,
        customLabel: null,
        color: null,
        sortOrder: tabOrder.length - 1,
        createdAt: 0
      })
    }
    return {
      id: group.id,
      worktreeId: '',
      activeTabId,
      tabOrder
    }
  })
  return { groups: tabGroups, tabs }
}

it('watches displayed local documents across splits and the floating overlay only when recursive coverage is missing', () => {
  const worktreeId = 'wt'
  const floating = FLOATING_TERMINAL_WORKTREE_ID
  const file = (id: string, filePath: string, extra: Partial<OpenFile> = {}) =>
    openFile({ id, filePath, worktreeId, ...extra })
  const files = [
    file('outside', '/outside/file.md'),
    file('ignored', '/repo/node_modules/pkg/index.js', {
      relativePath: 'node_modules/pkg/index.js'
    }),
    file('leaf', '/repo/dist', { relativePath: 'dist', mode: 'markdown-preview' }),
    file('normal', '/repo/app.ts', { relativePath: 'app.ts' }),
    file('ssh', '/outside/ssh.md', { externalSshTargetId: 'c1' }),
    file('remote', '/outside/remote.md', { runtimeEnvironmentId: 'runtime' }),
    file('unsafe', 'C:/con.txt'),
    file('share', '\\\\server\\share\\file.md'),
    file('device', '\\\\?\\C:\\file.md'),
    file('tail', '/outside/log', { readOnly: true, liveTail: true }),
    file('hidden', '/outside/hidden.md'),
    file('note', '/scratch/note.md', { worktreeId: floating })
  ]
  const layout = makeLayout(
    files.slice(0, -2).map(({ id }) => ({
      id,
      activeEntityId: id,
      entityIds: id === 'outside' ? [id, 'hidden'] : [id]
    }))
  )
  const panel = makeLayout([{ id: 'panel', activeEntityId: 'note', entityIds: ['note'] }])
  const state = {
    ...useAppStore.getState(),
    repos: [{ id: 'r1', path: '/repo', displayName: 'repo', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { r1: [makeWorktree({ id: worktreeId, repoId: 'r1', path: '/repo' })] },
    activeWorktreeId: worktreeId,
    floatingWorkspacePanelOpen: true,
    floatingWorkspaceEnabledForWindow: true,
    openFiles: files,
    groupsByWorktree: { wt: layout.groups, [floating]: panel.groups },
    unifiedTabsByWorktree: { wt: layout.tabs, [floating]: panel.tabs }
  }
  const paths = () =>
    [...selectVisibleDocumentWatches(state, []).values()].map((t) => [
      t.documentPath,
      t.access?.kind
    ])
  expect(paths()).toEqual([
    ['/outside/file.md', 'user-file'],
    ['/repo/node_modules/pkg/index.js', undefined],
    ['/repo/dist', undefined],
    ['/scratch/note.md', 'user-file']
  ])
  state.floatingWorkspacePanelOpen = false
  state.groupsByWorktree = {
    ...state.groupsByWorktree,
    wt: [{ ...layout.groups[0], activeTabId: 'tab:outside:hidden' }]
  }
  expect(paths()).toEqual([['/outside/hidden.md', 'user-file']])
})
