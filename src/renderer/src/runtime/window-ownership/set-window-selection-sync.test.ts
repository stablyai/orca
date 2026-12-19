// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../shared/worktree/types'
import { webviewRegistry } from '@/components/browser-pane/host-guest/webview-registry'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { installSetWindowSelectionSync } from './set-window-selection-sync'
import { installWindowOwnershipSelectionSync } from './window-ownership-selection-sync'

const initialStoreState = useAppStore.getState()
const FOLDER_ID = '11111111-2222-4333-8444-555555555555'
const OLD_FOLDER_KEY = folderWorkspaceKey(FOLDER_ID)
const NEW_WORKTREE_KEY = `repo-anchor::/projects/root::workspace:${FOLDER_ID}`
const SIBLING_WORKTREE_KEY = 'repo-sibling::/projects/sibling'
const REMOTE_HOST: ExecutionHostId = 'runtime:paired-box'

function makeWorktree(
  id: string,
  repoId: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): Worktree {
  return {
    id,
    repoId,
    hostId,
    path: '/projects/root',
    head: 'HEAD',
    branch: 'main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1
  }
}

function makeFolderWorkspace(
  id: string,
  executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): FolderWorkspace {
  return {
    id,
    projectGroupId: 'grp-twin',
    name: 'Local chat',
    folderPath: '/projects/root',
    executionHostId,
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

function stubWindowIdentity(windowKey: string, windowKind: 'workspace' | 'tab' | 'main'): void {
  vi.stubGlobal('window', {
    api: {
      ownership: {
        windowKey,
        windowKind
      }
    }
  })
}

describe('window selection across ownership changes', () => {
  const unsubs: (() => void)[] = []

  beforeEach(() => {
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
    vi.stubGlobal('api', { ownership: { windowKey: 'main', windowKind: 'main' } })
    const hostId = LOCAL_EXECUTION_HOST_ID
    const moved = 'repo::/projects/moved'
    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: moved,
      activeWorkspaceKey: worktreeWorkspaceKey(moved),
      activeWorkspaceExecutionHostId: hostId,
      worktreesByRepo: { repo: [makeWorktree(moved, 'repo')] }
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
    stubWindowIdentity('main', 'main')
    const hostId = LOCAL_EXECUTION_HOST_ID
    const moved = 'repo::/projects/moved'
    const sibling = 'repo::/projects/sibling'
    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: moved,
      activeWorkspaceKey: worktreeWorkspaceKey(moved),
      activeWorkspaceExecutionHostId: hostId,
      worktreesByRepo: { repo: [makeWorktree(moved, 'repo'), makeWorktree(sibling, 'repo')] }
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
        ...makeWorktree(moved, 'repo'),
        removing: true,
        removalRecorded: true
      }
      useAppStore.setState({
        worktreesByRepo: { repo: [retired, makeWorktree(sibling, 'repo')] }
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
    stubWindowIdentity('main', 'main')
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
        'repo-sibling': [makeWorktree(SIBLING_WORKTREE_KEY, 'repo-sibling')],
        'repo-anchor': [makeWorktree(NEW_WORKTREE_KEY, 'repo-anchor')]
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

  it('keeps active selection on the upgraded workspace (not null and not a second claimed sibling) while catalog refresh is still pending behind a held profile flush', () => {
    const winKey = 'win-workspace'
    stubWindowIdentity(winKey, 'workspace')

    const siblingWorktree = makeWorktree(SIBLING_WORKTREE_KEY, 'repo-sibling')
    const upgradedWorktree = makeWorktree(NEW_WORKTREE_KEY, 'repo-anchor')
    const oldFolder = makeFolderWorkspace(FOLDER_ID)

    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: OLD_FOLDER_KEY,
      activeWorkspaceKey: OLD_FOLDER_KEY,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      folderWorkspaces: [oldFolder],
      worktreesByRepo: { 'repo-sibling': [siblingWorktree] }
    })

    const oldLocalIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, OLD_FOLDER_KEY)
    const newLocalIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, NEW_WORKTREE_KEY)
    const siblingIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, SIBLING_WORKTREE_KEY)

    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: winKey,
            claims: [
              { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: OLD_FOLDER_KEY },
              {
                kind: 'workspace',
                hostId: LOCAL_EXECUTION_HOST_ID,
                workspaceKey: SIBLING_WORKTREE_KEY
              }
            ]
          }
        ],
        ownerByWorkspace: {
          [oldLocalIdentity]: winKey,
          [siblingIdentity]: winKey
        }
      },
      { hydrated: true }
    )

    installSetWindowSelectionSync(unsubs)
    expect(useAppStore.getState().activeWorktreeId).toBe(OLD_FOLDER_KEY)

    const observedActiveIds: (string | null)[] = []
    unsubs.push(
      useAppStore.subscribe((next, prev) => {
        if (next.activeWorktreeId !== prev.activeWorktreeId) {
          observedActiveIds.push(next.activeWorktreeId)
        }
      })
    )

    // Main remaps ownership and broadcasts immediately while profile flush is still held (catalog still lacks NEW_WORKTREE_KEY).
    const migratedSnapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: winKey,
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: NEW_WORKTREE_KEY },
            {
              kind: 'workspace',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: SIBLING_WORKTREE_KEY
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [newLocalIdentity]: winKey,
        [siblingIdentity]: winKey
      },
      migratedLocalWorktreeIds: [[OLD_FOLDER_KEY, NEW_WORKTREE_KEY]]
    }
    setWindowOwnershipSnapshot(migratedSnapshot, { hydrated: true })

    // Before catalog refresh lands, selection must already be on NEW_WORKTREE_KEY (never null, never switched to SIBLING_WORKTREE_KEY).
    expect(useAppStore.getState().activeWorktreeId).toBe(NEW_WORKTREE_KEY)
    expect(useAppStore.getState().activeWorkspaceKey).toBe(worktreeWorkspaceKey(NEW_WORKTREE_KEY))
    expect(observedActiveIds).toEqual([NEW_WORKTREE_KEY])

    // Once the held profile flush resolves and catalog refreshes, selection remains on NEW_WORKTREE_KEY.
    useAppStore.setState({
      folderWorkspaces: [],
      worktreesByRepo: {
        'repo-sibling': [siblingWorktree],
        'repo-anchor': [upgradedWorktree]
      }
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(NEW_WORKTREE_KEY)
    expect(useAppStore.getState().activeWorkspaceKey).toBe(worktreeWorkspaceKey(NEW_WORKTREE_KEY))
  })

  it('does not blank a single-claim workspace window while catalog refresh is pending', () => {
    const winKey = 'win-single-workspace'
    stubWindowIdentity(winKey, 'workspace')

    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: OLD_FOLDER_KEY,
      activeWorkspaceKey: OLD_FOLDER_KEY,
      activeWorkspaceExecutionHostId: null,
      folderWorkspaces: [makeFolderWorkspace(FOLDER_ID)],
      worktreesByRepo: {}
    })

    const oldLocalIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, OLD_FOLDER_KEY)
    const newLocalIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, NEW_WORKTREE_KEY)

    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: winKey,
            claims: [
              { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: OLD_FOLDER_KEY }
            ]
          }
        ],
        ownerByWorkspace: { [oldLocalIdentity]: winKey }
      },
      { hydrated: true }
    )

    installSetWindowSelectionSync(unsubs)

    const observedActiveIds: (string | null)[] = []
    unsubs.push(
      useAppStore.subscribe((next, prev) => {
        if (next.activeWorktreeId !== prev.activeWorktreeId) {
          observedActiveIds.push(next.activeWorktreeId)
        }
      })
    )

    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: winKey,
            claims: [
              { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: NEW_WORKTREE_KEY }
            ]
          }
        ],
        ownerByWorkspace: { [newLocalIdentity]: winKey },
        migratedLocalWorktreeIds: [[OLD_FOLDER_KEY, NEW_WORKTREE_KEY]]
      },
      { hydrated: true }
    )

    expect(useAppStore.getState().activeWorktreeId).toBe(NEW_WORKTREE_KEY)
    expect(observedActiveIds).toEqual([NEW_WORKTREE_KEY])
  })

  it('rekeys a tab window active selection immediately and leaves paired-host twins untouched', () => {
    // 1. Paired-host twin in a workspace window is NOT rekeyed by a local migration.
    const remoteWin = 'win-remote-workspace'
    stubWindowIdentity(remoteWin, 'workspace')
    const remoteIdentity = workspaceIdentityOf(REMOTE_HOST, OLD_FOLDER_KEY)
    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: OLD_FOLDER_KEY,
      activeWorkspaceKey: OLD_FOLDER_KEY,
      activeWorkspaceExecutionHostId: REMOTE_HOST,
      folderWorkspaces: [makeFolderWorkspace(FOLDER_ID, REMOTE_HOST)],
      worktreesByRepo: {}
    })
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: remoteWin,
            claims: [{ kind: 'workspace', hostId: REMOTE_HOST, workspaceKey: OLD_FOLDER_KEY }]
          }
        ],
        ownerByWorkspace: { [remoteIdentity]: remoteWin }
      },
      { hydrated: true }
    )
    installSetWindowSelectionSync(unsubs)

    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: remoteWin,
            claims: [{ kind: 'workspace', hostId: REMOTE_HOST, workspaceKey: OLD_FOLDER_KEY }]
          }
        ],
        ownerByWorkspace: { [remoteIdentity]: remoteWin },
        migratedLocalWorktreeIds: [[OLD_FOLDER_KEY, NEW_WORKTREE_KEY]]
      },
      { hydrated: true }
    )

    expect(useAppStore.getState().activeWorktreeId).toBe(OLD_FOLDER_KEY)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(REMOTE_HOST)

    for (const unsub of unsubs.splice(0)) {
      unsub()
    }

    // 2. Local tab window rekeys activeWorktreeId immediately before catalog refresh lands.
    const tabWin = 'win-tab'
    stubWindowIdentity(tabWin, 'tab')
    const newLocalIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, NEW_WORKTREE_KEY)
    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: OLD_FOLDER_KEY,
      activeWorkspaceKey: OLD_FOLDER_KEY,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      folderWorkspaces: [makeFolderWorkspace(FOLDER_ID)],
      worktreesByRepo: {}
    })
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: tabWin,
            claims: [
              {
                kind: 'group',
                hostId: LOCAL_EXECUTION_HOST_ID,
                workspaceKey: OLD_FOLDER_KEY,
                groupId: 'grp-editor'
              }
            ]
          }
        ],
        ownerByWorkspace: {
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, OLD_FOLDER_KEY)]: 'win-ws'
        }
      },
      { hydrated: true }
    )
    installWindowOwnershipSelectionSync(unsubs)

    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: tabWin,
            claims: [
              {
                kind: 'group',
                hostId: LOCAL_EXECUTION_HOST_ID,
                workspaceKey: NEW_WORKTREE_KEY,
                groupId: 'grp-editor'
              }
            ]
          }
        ],
        ownerByWorkspace: { [newLocalIdentity]: 'win-ws' },
        migratedLocalWorktreeIds: [[OLD_FOLDER_KEY, NEW_WORKTREE_KEY]]
      },
      { hydrated: true }
    )

    expect(useAppStore.getState().activeWorktreeId).toBe(NEW_WORKTREE_KEY)
    expect(useAppStore.getState().activeWorkspaceKey).toBe(worktreeWorkspaceKey(NEW_WORKTREE_KEY))
  })
})
