import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Repo } from '../../../../../../shared/repository/repo-types'

type TabGroup = AppState['groupsByWorktree'][string][number]
type UnifiedTab = AppState['unifiedTabsByWorktree'][string][number]
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { hasIgnoredRecursiveWatchComponent } from './editor-external-watch-symlink-coverage'
import {
  getEditorExternalWatchTargetKey,
  selectEditorExternalWatchTargets,
  type EditorExternalWatchTarget
} from './editor-external-watch-targets'

const initial = useAppStore.getState()

afterEach(() => {
  useAppStore.setState(initial, true)
})

const repo = (id: string, overrides: Partial<Repo> = {}): Repo => ({
  id,
  path: '/repo',
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  ...overrides
})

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

const docTargets = (): EditorExternalWatchTarget[] =>
  selectEditorExternalWatchTargets(useAppStore.getState()).targets.filter((t) => t.documentPath)

describe('local document watch target selection and exclusions', () => {
  it('selects outside, floating, and ignored-dir files across visible splits while tracking hidden tabs as unwatched', () => {
    const wt = makeWorktree({ id: 'wt-1', repoId: 'r1', path: '/repo' })
    const outside = openFile({
      id: 'f-outside',
      worktreeId: 'wt-1',
      filePath: '/outside/notes.md',
      relativePath: '/outside/notes.md'
    })
    const ignoredAncestor = openFile({
      id: 'f-ignored',
      worktreeId: 'wt-1',
      filePath: '/repo/node_modules/pkg/index.js',
      relativePath: 'node_modules/pkg/index.js'
    })
    const ignoredLeaf = openFile({
      id: 'f-leaf',
      worktreeId: 'wt-1',
      filePath: '/repo/dist',
      relativePath: 'dist',
      mode: 'markdown-preview'
    })
    const normalInRoot = openFile({
      id: 'f-normal',
      worktreeId: 'wt-1',
      filePath: '/repo/src/app.ts',
      relativePath: 'src/app.ts'
    })
    const hiddenOutside = openFile({
      id: 'f-hidden',
      worktreeId: 'wt-1',
      filePath: '/outside/hidden.md',
      relativePath: '/outside/hidden.md'
    })
    const floatingDoc = openFile({
      id: 'f-float',
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      filePath: '/scratch/todo.md',
      relativePath: '/scratch/todo.md'
    })

    const wtLayout = makeLayout([
      { id: 'g1', activeEntityId: 'f-outside', entityIds: ['f-outside', 'f-hidden'] },
      { id: 'g2', activeEntityId: 'f-ignored', entityIds: ['f-ignored', 'f-normal'] },
      { id: 'g3', activeEntityId: 'f-leaf', entityIds: ['f-leaf'] }
    ])
    const floatLayout = makeLayout([
      { id: 'gf', activeEntityId: 'f-float', entityIds: ['f-float'] }
    ])

    useAppStore.setState({
      repos: [repo('r1')],
      worktreesByRepo: { r1: [wt] },
      activeWorktreeId: 'wt-1',
      floatingWorkspacePanelOpen: true,
      floatingWorkspaceEnabledForWindow: true,
      openFiles: [outside, ignoredAncestor, ignoredLeaf, normalInRoot, hiddenOutside, floatingDoc],
      groupsByWorktree: {
        'wt-1': wtLayout.groups,
        [FLOATING_TERMINAL_WORKTREE_ID]: floatLayout.groups
      },
      unifiedTabsByWorktree: {
        'wt-1': wtLayout.tabs,
        [FLOATING_TERMINAL_WORKTREE_ID]: floatLayout.tabs
      }
    })

    const snap = selectEditorExternalWatchTargets(useAppStore.getState())
    const docs = snap.targets.filter((t) => t.documentPath)
    expect(docs).toEqual([
      {
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
        worktreePath: '/scratch',
        connectionId: undefined,
        runtimeEnvironmentId: null,
        documentPath: '/scratch/todo.md',
        access: { kind: 'user-file' }
      },
      {
        worktreeId: 'wt-1',
        worktreePath: '/outside',
        connectionId: undefined,
        runtimeEnvironmentId: null,
        documentPath: '/outside/notes.md',
        access: { kind: 'user-file' }
      },
      {
        worktreeId: 'wt-1',
        worktreePath: '/repo',
        connectionId: undefined,
        runtimeEnvironmentId: null,
        documentPath: '/repo/dist'
      },
      {
        worktreeId: 'wt-1',
        worktreePath: '/repo/node_modules/pkg',
        connectionId: undefined,
        runtimeEnvironmentId: null,
        documentPath: '/repo/node_modules/pkg/index.js'
      }
    ])
    expect(
      snap.unwatchedTargetKeys.has(
        getEditorExternalWatchTargetKey({
          worktreeId: 'wt-1',
          worktreePath: '/outside',
          connectionId: undefined,
          runtimeEnvironmentId: null,
          documentPath: '/outside/hidden.md',
          access: { kind: 'user-file' }
        })
      )
    ).toBe(true)

    // Adding more hidden tabs does not increase watched document targets.
    const extraHidden = Array.from({ length: 10 }, (_, index) =>
      openFile({
        id: `f-extra-${index}`,
        worktreeId: 'wt-1',
        filePath: `/outside/extra-${index}.md`,
        relativePath: `/outside/extra-${index}.md`
      })
    )
    useAppStore.setState((s) => ({ openFiles: [...s.openFiles, ...extraHidden] }))
    expect(docTargets()).toHaveLength(4)

    // Hiding floating panel drops the floating document watch and records it unwatched.
    useAppStore.setState({ floatingWorkspacePanelOpen: false })
    const afterHide = selectEditorExternalWatchTargets(useAppStore.getState())
    expect(afterHide.targets.filter((t) => t.documentPath)).toHaveLength(3)
    expect(
      afterHide.unwatchedTargetKeys.has(
        getEditorExternalWatchTargetKey({
          worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
          worktreePath: '/scratch',
          connectionId: undefined,
          runtimeEnvironmentId: null,
          documentPath: '/scratch/todo.md',
          access: { kind: 'user-file' }
        })
      )
    ).toBe(true)

    // Revealing the hidden tab moves it from unwatchedTargetKeys into targets.
    const revealedLayout = makeLayout([
      { id: 'g1', activeEntityId: 'f-hidden', entityIds: ['f-outside', 'f-hidden'] },
      { id: 'g2', activeEntityId: 'f-ignored', entityIds: ['f-ignored', 'f-normal'] },
      { id: 'g3', activeEntityId: 'f-leaf', entityIds: ['f-leaf'] }
    ])
    useAppStore.setState((s) => ({
      groupsByWorktree: { ...s.groupsByWorktree, 'wt-1': revealedLayout.groups },
      unifiedTabsByWorktree: { ...s.unifiedTabsByWorktree, 'wt-1': revealedLayout.tabs }
    }))
    const afterReveal = selectEditorExternalWatchTargets(useAppStore.getState())
    expect(afterReveal.targets.some((t) => t.documentPath === '/outside/hidden.md')).toBe(true)
    expect(afterReveal.targets.some((t) => t.documentPath === '/outside/notes.md')).toBe(false)

    // Unrelated background worktree tab/group writes hit Stage 2 cache without rebuilding snapshot.
    const beforeBgWrite = selectEditorExternalWatchTargets(useAppStore.getState())
    useAppStore.setState((s) => ({
      unifiedTabsByWorktree: {
        ...s.unifiedTabsByWorktree,
        'wt-unrelated': []
      },
      groupsByWorktree: {
        ...s.groupsByWorktree,
        'wt-unrelated': []
      }
    }))
    expect(selectEditorExternalWatchTargets(useAppStore.getState())).toBe(beforeBgWrite)
  })

  it('excludes unsafe, non-local, virtual, untitled, live-tail, and missing-catalog files while supporting drive roots and client-local read-only tabs', () => {
    const wt = makeWorktree({ id: 'wt-1', repoId: 'r1', path: '/repo' })
    const sshWt = makeWorktree({
      id: 'wt-ssh',
      repoId: 'r-ssh',
      path: '/remote/repo',
      hostId: 'ssh:c1'
    })
    const candidates: OpenFile[] = [
      openFile({
        id: 'live',
        worktreeId: 'wt-1',
        filePath: '/outside/live.log',
        liveTail: true,
        readOnly: true
      }),
      openFile({ id: 'untitled', worktreeId: 'wt-1', filePath: '/outside/u.md', isUntitled: true }),
      openFile({ id: 'virtual', worktreeId: 'wt-1', filePath: '/outside/v.md', mode: 'diff' }),
      openFile({
        id: 'ssh-ext',
        worktreeId: 'wt-1',
        filePath: '/outside/s.md',
        externalSshTargetId: 'c1'
      }),
      openFile({
        id: 'remote',
        worktreeId: 'wt-1',
        filePath: '/outside/r.md',
        runtimeEnvironmentId: 'env-1'
      }),
      openFile({ id: 'unc', worktreeId: 'wt-1', filePath: '\\\\server\\share\\a.md' }),
      openFile({
        id: 'wsl',
        worktreeId: 'wt-1',
        filePath: '\\\\wsl.localhost\\Ubuntu\\home\\a.md'
      }),
      openFile({ id: 'dev', worktreeId: 'wt-1', filePath: '\\\\?\\C:\\notes.md' }),
      openFile({ id: 'reserved', worktreeId: 'wt-1', filePath: 'C:\\dir\\CON.txt' }),
      openFile({ id: 'missing-catalog', worktreeId: 'wt-unknown', filePath: '/outside/orphan.md' }),
      openFile({
        id: 'drive-win',
        worktreeId: 'wt-1',
        filePath: 'C:\\notes.md',
        relativePath: 'C:\\notes.md'
      }),
      openFile({
        id: 'drive-posix',
        worktreeId: 'wt-1',
        filePath: '/notes.md',
        relativePath: '/notes.md'
      }),
      openFile({
        id: 'ro-on-ssh',
        worktreeId: 'wt-ssh',
        filePath: '/vault/log.md',
        relativePath: '/vault/log.md',
        readOnly: true
      })
    ]

    const wt1Ids = candidates.filter((f) => f.worktreeId === 'wt-1').map((f) => f.id)
    const wt1Layout = makeLayout(
      wt1Ids.map((id, i) => ({ id: `g-${i}`, activeEntityId: id, entityIds: [id] }))
    )
    const missingLayout = makeLayout([
      { id: 'gm', activeEntityId: 'missing-catalog', entityIds: ['missing-catalog'] }
    ])
    const sshLayout = makeLayout([
      { id: 'gs', activeEntityId: 'ro-on-ssh', entityIds: ['ro-on-ssh'] }
    ])

    useAppStore.setState({
      repos: [repo('r1'), repo('r-ssh', { connectionId: 'c1', executionHostId: 'ssh:c1' })],
      worktreesByRepo: { r1: [wt], 'r-ssh': [sshWt] },
      activeWorktreeId: 'wt-1',
      lastVisitedAtByWorktreeId: { 'wt-1': 2, 'wt-ssh': 1 },
      openFiles: candidates,
      groupsByWorktree: {
        'wt-1': wt1Layout.groups,
        'wt-unknown': missingLayout.groups,
        'wt-ssh': sshLayout.groups
      },
      unifiedTabsByWorktree: {
        'wt-1': wt1Layout.tabs,
        'wt-unknown': missingLayout.tabs,
        'wt-ssh': sshLayout.tabs
      }
    })

    expect(
      docTargets().map((t) => ({
        worktreeId: t.worktreeId,
        worktreePath: t.worktreePath,
        documentPath: t.documentPath,
        access: t.access
      }))
    ).toEqual([
      {
        worktreeId: 'wt-1',
        worktreePath: '/',
        documentPath: '/notes.md',
        access: { kind: 'user-file' }
      },
      {
        worktreeId: 'wt-1',
        worktreePath: 'C:\\',
        documentPath: 'C:\\notes.md',
        access: { kind: 'user-file' }
      },
      {
        worktreeId: 'wt-ssh',
        worktreePath: '/vault',
        documentPath: '/vault/log.md',
        access: { kind: 'user-file' }
      }
    ])
  })

  it('handles Windows case folding and literal POSIX backslashes for ignored recursive components', () => {
    expect(hasIgnoredRecursiveWatchComponent('C:\\repo\\NODE_MODULES\\pkg\\a.ts', 'C:\\repo')).toBe(
      true
    )
    expect(hasIgnoredRecursiveWatchComponent('C:\\repo\\Build', 'C:\\repo')).toBe(true)
    expect(hasIgnoredRecursiveWatchComponent('/repo/node_modules\\readme.md', '/repo')).toBe(false)
    expect(hasIgnoredRecursiveWatchComponent('/repo/node_modules/readme.md', '/repo')).toBe(true)
    expect(hasIgnoredRecursiveWatchComponent('/repo/build', '/repo')).toBe(true)
    expect(hasIgnoredRecursiveWatchComponent('/outside/node_modules/a.ts', '/repo')).toBe(false)
  })
})
