// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultWorkspaceSession } from '../../../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session/workspace-session-state-types'

const OWNER = 'repo::/new'
const OTHER = 'other::/other'
const PARENT = 'folder:parent'
const PATH = '/new/a.txt'
const MOVED_ID = 'editor:repo%3A%3A%2Fnew:local:%2Fnew%2Fa.txt'

/** A saved session: each owner's draft of PATH, and the file id each workspace's one tab names. */
function savedSession(
  drafts: Record<string, string>,
  tabs: Record<string, string>
): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: Object.fromEntries(
      Object.entries(drafts).map(([worktreeId, dirtyDraftContent]) => [
        worktreeId,
        [
          {
            filePath: PATH,
            relativePath: 'a.txt',
            worktreeId,
            language: 'plaintext',
            dirtyDraftContent
          }
        ]
      ])
    ),
    unifiedTabs: Object.fromEntries(
      Object.entries(tabs).map(([worktreeId, entityId]) => [
        worktreeId,
        [
          {
            id: `tab-${worktreeId}`,
            entityId,
            groupId: `group-${worktreeId}`,
            worktreeId,
            contentType: 'editor',
            label: 'a.txt',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      ])
    ),
    tabGroups: Object.fromEntries(
      Object.keys(tabs).map((worktreeId) => [
        worktreeId,
        [
          {
            id: `group-${worktreeId}`,
            worktreeId,
            activeTabId: `tab-${worktreeId}`,
            tabOrder: [`tab-${worktreeId}`]
          }
        ]
      ])
    )
  }
}

function restart(session: WorkspaceSessionState): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    repos: ['repo::/new', 'other::/other'].map((key) => {
      const [id, path] = key.split('::')
      return { id: id!, path: path!, kind: 'folder', displayName: id!, badgeColor: '', addedAt: 1 }
    }),
    worktreesByRepo: {
      repo: [makeWorktree({ id: OWNER, repoId: 'repo', path: '/new', hostId: 'local' })],
      other: [makeWorktree({ id: OTHER, repoId: 'other', path: '/other', hostId: 'local' })]
    }
  })
  const options = { additionalValidWorkspaceKeys: [PARENT] as const }
  useAppStore.getState().hydrateTabsSession(session, options)
  useAppStore.getState().hydrateEditorSession(session, options)
}

/** The file owner and draft each restored tab reaches through its own file id. */
function draftsByTab(): Record<string, unknown> {
  const { unifiedTabsByWorktree, openFiles, editorDrafts } = useAppStore.getState()
  return Object.fromEntries(
    Object.entries(unifiedTabsByWorktree).flatMap(([key, tabs]) =>
      tabs.map(({ entityId }) => [
        key,
        [openFiles.find((file) => file.id === entityId)?.worktreeId, editorDrafts[entityId]]
      ])
    )
  )
}

describe('a draft shown only in another workspace across a restart', () => {
  it.each([
    ['a moved folder project', MOVED_ID],
    ['a project that never moved', PATH]
  ])('stays in its tab for %s', (_name, fileId) => {
    restart(savedSession({ [OWNER]: 'typed' }, { [PARENT]: fileId }))
    expect(draftsByTab()).toEqual({ [PARENT]: [OWNER, 'typed'] })
  })

  it.each([
    ['first', [OWNER, OTHER]],
    ['last', [OTHER, OWNER]]
  ])("stays apart from another project's draft of the same path, saved %s", (_name, owners) => {
    restart(
      savedSession(Object.fromEntries(owners.map((owner) => [owner, `typed ${owner}`])), {
        [PARENT]: MOVED_ID,
        [OTHER]: PATH
      })
    )
    expect(draftsByTab()).toEqual({
      [PARENT]: [OWNER, `typed ${OWNER}`],
      [OTHER]: [OTHER, `typed ${OTHER}`]
    })
  })

  it.each([
    ['the whole session', { [PARENT]: MOVED_ID }],
    ['only the restored workspace', {}]
  ])('stays in its tab when a restore of its project alone reads %s', (_name, tabs) => {
    restart(savedSession({ [OWNER]: 'typed' }, { [PARENT]: MOVED_ID }))
    const options = { replaceWorkspaceKeys: [OWNER], preserveActiveSelection: true }
    const session = savedSession({ [OWNER]: 'newer' }, tabs)
    useAppStore.getState().hydrateTabsSession(session, options)
    useAppStore.getState().hydrateEditorSession(session, options)
    expect(draftsByTab()).toEqual({ [PARENT]: [OWNER, 'newer'] })
  })

  it("leaves another project's draft of the same path alone when its project is restored", () => {
    const tabs = { [PARENT]: MOVED_ID, [OTHER]: PATH }
    restart(savedSession({ [OWNER]: 'typed', [OTHER]: 'other' }, tabs))
    const options = { replaceWorkspaceKeys: [OWNER], preserveActiveSelection: true }
    const session = savedSession({ [OWNER]: 'newer', [OTHER]: 'stale' }, tabs)
    useAppStore.getState().hydrateTabsSession(session, options)
    useAppStore.getState().hydrateEditorSession(session, options)
    expect(draftsByTab()).toEqual({ [PARENT]: [OWNER, 'newer'], [OTHER]: [OTHER, 'other'] })
  })
})
