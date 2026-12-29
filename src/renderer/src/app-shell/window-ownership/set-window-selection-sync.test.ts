// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../shared/worktree/types'
import { webviewRegistry } from '@/lib/browser/guest/webview-registry'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { installWindowOwnershipSelectionSync } from './window-ownership-selection-sync'

const initialStoreState = useAppStore.getState()
const FOLDER_ID = '11111111-2222-4333-8444-555555555555'
const OLD_FOLDER_KEY = folderWorkspaceKey(FOLDER_ID)
const NEW_WORKTREE_KEY = `repo-anchor::/projects/root::workspace:${FOLDER_ID}`
const SIBLING_WORKTREE_KEY = 'repo-sibling::/projects/sibling'

function localWorktree(id: string, repoId: string): Worktree {
  return makeWorktree({ id, repoId, hostId: LOCAL_EXECUTION_HOST_ID })
}

function makeFolderWorkspace(id: string): FolderWorkspace {
  return {
    id,
    projectGroupId: 'grp-twin',
    name: 'Local chat',
    folderPath: '/projects/root',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
}

describe('window selection across ownership changes', () => {
  const unsubs: (() => void)[] = []

  beforeEach(() => {
    vi.stubGlobal('api', { ownership: { windowKey: 'main', windowKind: 'main' } })
    useAppStore.setState(initialStoreState, true)
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  })

  afterEach(() => {
    for (const unsub of unsubs.splice(0)) {
      unsub()
    }
    useAppStore.setState(initialStoreState, true)
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
    vi.unstubAllGlobals()
  })

  it('blurs the focused guest before clearing the last owned workspace', () => {
    const hostId = LOCAL_EXECUTION_HOST_ID
    const moved = 'repo::/projects/moved'
    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: moved,
      activeWorkspaceKey: worktreeWorkspaceKey(moved),
      activeWorkspaceExecutionHostId: hostId,
      worktreesByRepo: { repo: [localWorktree(moved, 'repo')] }
    })
    installWindowOwnershipSelectionSync(unsubs)
    const guest = document.createElement('webview')
    const isWebview = (element: HTMLElement): element is Electron.WebviewTag =>
      element.localName === 'webview'
    if (!isWebview(guest)) {
      throw new Error('Expected a webview guest')
    }
    guest.tabIndex = 0
    document.body.append(guest)
    webviewRegistry.set('moved', guest)
    unsubs.push(() => {
      webviewRegistry.delete('moved')
      guest.remove()
    })
    guest.focus()
    let selectionAtBlur: string | null = null
    guest.addEventListener('blur', () => {
      selectionAtBlur = useAppStore.getState().activeWorktreeId
    })
    setWindowOwnershipSnapshot(
      { claims: [], ownerByWorkspace: { [workspaceIdentityOf(hostId, moved)]: 'other' } },
      { hydrated: true }
    )
    expect([selectionAtBlur, useAppStore.getState().activeWorktreeId]).toEqual([moved, null])
  })

  it.each(['away', 'retired'])('skips the %s checkout after Tasks', async (status) => {
    const hostId = LOCAL_EXECUTION_HOST_ID
    const moved = 'repo::/projects/moved'
    const sibling = 'repo::/projects/sibling'
    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: moved,
      activeWorkspaceKey: worktreeWorkspaceKey(moved),
      activeWorkspaceExecutionHostId: hostId,
      worktreesByRepo: { repo: [localWorktree(moved, 'repo'), localWorktree(sibling, 'repo')] }
    })
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
    installWindowOwnershipSelectionSync(unsubs)
    const selection = () => {
      const state = useAppStore.getState()
      return [
        state.activeView,
        state.activeWorktreeId,
        state.activeWorkspaceKey,
        state.activeWorkspaceExecutionHostId
      ]
    }
    useAppStore.getState().setActiveView('tasks')
    setWindowOwnershipSnapshot(
      {
        claims: [
          { windowKey: 'other', claims: [{ kind: 'workspace', hostId, workspaceKey: moved }] }
        ],
        ownerByWorkspace: { [workspaceIdentityOf(hostId, moved)]: 'other' }
      },
      { hydrated: true }
    )
    const onPage = selection()
    if (status === 'retired') {
      const retired: Worktree = {
        ...localWorktree(moved, 'repo'),
        removing: true,
        removalRecorded: true
      }
      useAppStore.setState({
        worktreesByRepo: { repo: [retired, localWorktree(sibling, 'repo')] }
      })
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
    }
    useAppStore.getState().closeTaskPage()
    await Promise.resolve()
    expect([onPage, selection()]).toEqual([
      ['tasks', null, null, null],
      ['terminal', sibling, worktreeWorkspaceKey(sibling), hostId]
    ])
  })

  it('restores a returned folder by its upgraded worktree id after Tasks', async () => {
    const hostId = LOCAL_EXECUTION_HOST_ID
    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'tasks',
      activeWorktreeId: OLD_FOLDER_KEY,
      activeWorkspaceKey: OLD_FOLDER_KEY,
      activeWorkspaceExecutionHostId: hostId,
      folderWorkspaces: [makeFolderWorkspace(FOLDER_ID)]
    })
    setWindowOwnershipSnapshot(
      { claims: [], ownerByWorkspace: { [workspaceIdentityOf(hostId, OLD_FOLDER_KEY)]: 'other' } },
      { hydrated: true }
    )
    installWindowOwnershipSelectionSync(unsubs)
    useAppStore.setState({
      folderWorkspaces: [],
      worktreesByRepo: {
        'repo-sibling': [localWorktree(SIBLING_WORKTREE_KEY, 'repo-sibling')],
        'repo-anchor': [localWorktree(NEW_WORKTREE_KEY, 'repo-anchor')]
      },
      lastVisitedAtByWorktreeId: { [SIBLING_WORKTREE_KEY]: 100 }
    })
    setWindowOwnershipSnapshot(
      {
        claims: [],
        ownerByWorkspace: { [workspaceIdentityOf(hostId, NEW_WORKTREE_KEY)]: 'other' },
        migratedLocalWorktreeIds: [[OLD_FOLDER_KEY, NEW_WORKTREE_KEY]]
      },
      { hydrated: true }
    )
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    useAppStore.getState().closeTaskPage()
    await Promise.resolve()
    expect(useAppStore.getState().activeWorktreeId).toBe(NEW_WORKTREE_KEY)
  })
})
