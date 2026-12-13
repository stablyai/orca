// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  resolveWindowClaimMembershipRoots
} from '../../../../../shared/window-ownership/project-membership-roots'
import {
  pruneRestoredWindowClaims,
  type PersistedOwnershipWindowRecord,
  type RestoreCatalogSnapshot
} from '../../../../../shared/window-ownership/window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  encodeWindowOwnershipPayload,
  hasMembershipClaim,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowOwnershipSnapshot,
  type WindowOwnershipView
} from '../../../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../../../shared/window-ownership/window-group-claims'
import {
  desiredOwners,
  ownerByWorkspaceRecord
} from '../../../../../shared/window-ownership/window-owner-resolution'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { projectWindowSessionForRead } from '../../../../../main/runtime/window-ownership/window-view-session-read-projection'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { installSetWindowSelectionSync } from '@/runtime/window-ownership/set-window-selection-sync'
import { installWindowOwnershipSelectionSync } from '@/runtime/window-ownership/window-ownership-selection-sync'
import { useAppStore } from '@/store/index'
import { makeTab } from '../testing/terminal-tab.test-fixture'
import { makeWorktree } from '../../slices/worktrees/worktree.test-fixture'

const initialStoreState = useAppStore.getState()

const REPO_ID = 'repo-alpha'
const WS_1 = `${REPO_ID}::/work/alpha-1`
const WS_2 = `${REPO_ID}::/work/alpha-2`
const WS_3 = `${REPO_ID}::/work/alpha-3`
const WS_MAIN = `${REPO_ID}::/work/alpha-main`
const PAIRED_HOST: ExecutionHostId = 'runtime:paired-box'
const TWIN_FOLDER_ID = '22222222-3333-4444-8555-666666666666'
const TWIN_FOLDER_KEY = folderWorkspaceKey(TWIN_FOLDER_ID)
const GROUP_ID = '10000000-0000-4000-8000-000000000009'

function stubWindowIdentity(
  windowKey: string,
  windowKind: 'workspace' | 'project' | 'tab' | 'main'
): void {
  vi.stubGlobal('window', {
    api: {
      ownership: {
        windowKey,
        windowKind
      }
    }
  })
}

function makeFolder(
  id: string,
  executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): FolderWorkspace {
  return {
    id,
    projectGroupId: 'grp-1',
    name: `Folder ${id}`,
    folderPath: `/work/${id}`,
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

function seedLocalCatalog(): void {
  useAppStore.setState({
    repos: [
      {
        id: REPO_ID,
        path: '/work/alpha',
        displayName: 'alpha',
        badgeColor: '#000',
        addedAt: 1
      }
    ],
    worktreesByRepo: {
      [REPO_ID]: [
        makeWorktree({ id: WS_1, repoId: REPO_ID, path: '/work/alpha-1', isMainWorktree: true }),
        makeWorktree({ id: WS_2, repoId: REPO_ID, path: '/work/alpha-2' }),
        makeWorktree({ id: WS_3, repoId: REPO_ID, path: '/work/alpha-3' }),
        makeWorktree({ id: WS_MAIN, repoId: REPO_ID, path: '/work/alpha-main' })
      ]
    },
    folderWorkspaces: []
  })
}

const TAB_BY_WS: Record<string, string> = {
  [WS_1]: 'tab-alpha-1',
  [WS_2]: 'tab-alpha-2',
  [WS_3]: 'tab-alpha-3',
  [WS_MAIN]: 'tab-alpha-main',
  [TWIN_FOLDER_KEY]: 'tab-twin-folder'
}

function tabIdFor(ws: string, index: number): string {
  return TAB_BY_WS[ws] ?? `tab-ws-${index}`
}

function makeStoredSession(
  workspaces: readonly string[],
  overrides: Partial<WorkspaceSessionState> = {}
): WorkspaceSessionState {
  const tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] = {}
  const activeTabIdByWorktree: Record<string, string | null> = {}
  const openFilesByWorktree: NonNullable<WorkspaceSessionState['openFilesByWorktree']> = {}
  const activeFileIdByWorktree: Record<string, string | null> = {}
  workspaces.forEach((ws, index) => {
    const tabId = tabIdFor(ws, index)
    const filePath = `/work/${ws}/notes.ts`
    tabsByWorktree[ws] = [makeTab({ id: tabId, worktreeId: ws, ptyId: null, sortOrder: 0 })]
    activeTabIdByWorktree[ws] = tabId
    openFilesByWorktree[ws] = [
      {
        filePath,
        relativePath: 'notes.ts',
        worktreeId: ws,
        language: 'typescript'
      }
    ]
    activeFileIdByWorktree[ws] = filePath
  })
  return {
    ...getDefaultWorkspaceSession(),
    activeRepoId: REPO_ID,
    activeWorktreeId: WS_MAIN,
    activeWorkspaceKey: worktreeWorkspaceKey(WS_MAIN),
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    activeTabId: TAB_BY_WS[WS_MAIN],
    tabsByWorktree,
    activeTabIdByWorktree,
    openFilesByWorktree,
    activeFileIdByWorktree,
    ...overrides
  }
}

function restoreOwnershipFromPersistedRecords(
  records: readonly PersistedOwnershipWindowRecord[],
  catalog: RestoreCatalogSnapshot,
  rows: readonly Worktree[]
): {
  readonly snapshot: WindowOwnershipSnapshot
  readonly ownerOf: (ws: ReturnType<typeof workspaceIdentityOf>) => string
  readonly viewOf: (windowKey: string) => WindowOwnershipView | undefined
  readonly hasSecondaryClaims: boolean
} {
  const pruned = pruneRestoredWindowClaims(records, catalog)
  const roots = hasMembershipClaim(pruned.windowClaims)
    ? resolveWindowClaimMembershipRoots({ rows }, pruned.windowClaims)
    : EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
  const applied = desiredOwners(pruned.windowClaims, rows, roots)
  const viewsByWindow = new Map(
    pruned.restorable.map((entry) => [entry.windowKey, entry.payload.view])
  )
  return {
    snapshot: {
      claims: pruned.windowClaims,
      ownerByWorkspace: ownerByWorkspaceRecord(applied)
    },
    ownerOf: (ws) => applied.get(ws) ?? MAIN_WINDOW_KEY,
    viewOf: (windowKey) => viewsByWindow.get(windowKey),
    hasSecondaryClaims: pruned.windowClaims.length > 0
  }
}

function hydrateAndSync(
  projectedSession: WorkspaceSessionState,
  unsubs: (() => void)[],
  options?: Parameters<ReturnType<typeof useAppStore.getState>['hydrateWorkspaceSession']>[1]
): void {
  const store = useAppStore.getState()
  store.hydrateWorkspaceSession(projectedSession, options)
  store.hydrateTabsSession(projectedSession, options)
  store.hydrateEditorSession(projectedSession, options)
  installWindowOwnershipSelectionSync(unsubs)
  installSetWindowSelectionSync(unsubs)
  useAppStore.setState({ workspaceSessionReady: true })
}

describe('workspace terminal hydration active workspace selection', () => {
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

  it.each([
    { label: 'second claim', activeWs: WS_2 },
    { label: 'third claim', activeWs: WS_3 }
  ])(
    'keeps the projected $label active across reload of a multi-claim workspace window',
    ({ activeWs }) => {
      const winKey = 'win-multi-ws'
      stubWindowIdentity(winKey, 'workspace')
      seedLocalCatalog()

      const claims: WindowClaim[] = [
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 },
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 },
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_3 }
      ]
      const ownerByWorkspace: Record<string, string> = {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_1)]: winKey,
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_2)]: winKey,
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_3)]: winKey
      }
      setWindowOwnershipSnapshot(
        { claims: [{ windowKey: winKey, claims }], ownerByWorkspace },
        { hydrated: true }
      )

      const stored = makeStoredSession([WS_1, WS_2, WS_3, WS_MAIN])
      const view: WindowOwnershipView = {
        activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: activeWs },
        activeRepoId: REPO_ID
      }
      const projected = projectWindowSessionForRead(
        stored,
        LOCAL_EXECUTION_HOST_ID,
        winKey,
        (ws) => ownerByWorkspace[ws] ?? MAIN_WINDOW_KEY,
        true,
        view
      )

      hydrateAndSync(projected, unsubs)

      const state = useAppStore.getState()
      expect(state.activeWorktreeId).toBe(activeWs)
      expect(state.activeWorkspaceKey).toBe(worktreeWorkspaceKey(activeWs))
      expect(state.activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
      expect(state.activeTabId).toBe(TAB_BY_WS[activeWs])
      expect(state.activeFileId).toBe(`/work/${activeWs}/notes.ts`)
    }
  )

  it.each([
    { label: 'second claim', activeWs: WS_2 },
    { label: 'third claim', activeWs: WS_3 }
  ])(
    'keeps the projected $label active across a full app restart of a multi-claim workspace window',
    ({ activeWs }) => {
      const winKey = 'win-restart-multi-ws'
      stubWindowIdentity(winKey, 'workspace')
      seedLocalCatalog()

      const claims: WindowClaim[] = [
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 },
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 },
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_3 }
      ]
      const persistedPayload = encodeWindowOwnershipPayload({
        v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
        claims,
        view: {
          activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: activeWs },
          activeRepoId: REPO_ID
        }
      })

      const restored = restoreOwnershipFromPersistedRecords(
        [{ windowKey: winKey, kind: 'workspace', payload: persistedPayload }],
        {
          registeredProjects: new Set([projectIdentityOf(LOCAL_EXECUTION_HOST_ID, REPO_ID)]),
          existingFolderWorkspaces: new Set()
        },
        [
          makeWorktree({
            id: WS_1,
            hostId: LOCAL_EXECUTION_HOST_ID,
            repoId: REPO_ID,
            path: '/work/alpha-1'
          }),
          makeWorktree({
            id: WS_2,
            hostId: LOCAL_EXECUTION_HOST_ID,
            repoId: REPO_ID,
            path: '/work/alpha-2'
          }),
          makeWorktree({
            id: WS_3,
            hostId: LOCAL_EXECUTION_HOST_ID,
            repoId: REPO_ID,
            path: '/work/alpha-3'
          }),
          makeWorktree({
            id: WS_MAIN,
            hostId: LOCAL_EXECUTION_HOST_ID,
            repoId: REPO_ID,
            path: '/work/alpha-main'
          })
        ]
      )

      setWindowOwnershipSnapshot(restored.snapshot, { hydrated: true })
      const stored = makeStoredSession([WS_1, WS_2, WS_3, WS_MAIN])
      const projected = projectWindowSessionForRead(
        stored,
        LOCAL_EXECUTION_HOST_ID,
        winKey,
        restored.ownerOf,
        restored.hasSecondaryClaims,
        restored.viewOf(winKey)
      )

      hydrateAndSync(projected, unsubs)

      const state = useAppStore.getState()
      expect(state.activeWorktreeId).toBe(activeWs)
      expect(state.activeWorkspaceKey).toBe(worktreeWorkspaceKey(activeWs))
      expect(state.activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
      expect(state.activeTabId).toBe(TAB_BY_WS[activeWs])
      expect(state.activeFileId).toBe(`/work/${activeWs}/notes.ts`)
    }
  )

  it('falls back to the first claim when main projects no active workspace or an unowned workspace', () => {
    const winKey = 'win-fallback-ws'
    stubWindowIdentity(winKey, 'workspace')
    seedLocalCatalog()

    const claims: WindowClaim[] = [
      { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 },
      { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 }
    ]
    const ownerByWorkspace: Record<string, string> = {
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_1)]: winKey,
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_2)]: winKey
    }
    setWindowOwnershipSnapshot(
      { claims: [{ windowKey: winKey, claims }], ownerByWorkspace },
      { hydrated: true }
    )

    // Case 1: main projects null activeWorkspace (e.g. previous active workspace no longer owned).
    const stored = makeStoredSession([WS_1, WS_2, WS_MAIN])
    const projectedNull = projectWindowSessionForRead(
      stored,
      LOCAL_EXECUTION_HOST_ID,
      winKey,
      (ws) => ownerByWorkspace[ws] ?? MAIN_WINDOW_KEY,
      true,
      {
        activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_MAIN },
        activeRepoId: REPO_ID
      }
    )
    expect(projectedNull.activeWorktreeId).toBeNull()
    hydrateAndSync(projectedNull, unsubs)
    expect(useAppStore.getState().activeWorktreeId).toBe(WS_1)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)

    for (const unsub of unsubs.splice(0)) {
      unsub()
    }
    useAppStore.setState(initialStoreState, true)
    seedLocalCatalog()

    // Case 2: even if an unprojected session names a workspace owned by main, reject it and fall back to first claim.
    hydrateAndSync(stored, unsubs)
    expect(useAppStore.getState().activeWorktreeId).toBe(WS_1)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
  })

  it('preserves single-claim workspace windows, paired multi-claim windows, and paired-host twins', () => {
    // 1. Single-claim local workspace window.
    const localWin = 'win-single-local'
    stubWindowIdentity(localWin, 'workspace')
    seedLocalCatalog()
    const localClaims: WindowClaim[] = [
      { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 }
    ]
    const localOwners = { [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_1)]: localWin }
    setWindowOwnershipSnapshot(
      { claims: [{ windowKey: localWin, claims: localClaims }], ownerByWorkspace: localOwners },
      { hydrated: true }
    )
    const localProjected = projectWindowSessionForRead(
      makeStoredSession([WS_1, WS_MAIN]),
      LOCAL_EXECUTION_HOST_ID,
      localWin,
      (ws) => localOwners[ws] ?? MAIN_WINDOW_KEY,
      true,
      {
        activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 },
        activeRepoId: REPO_ID
      }
    )
    hydrateAndSync(localProjected, unsubs)
    expect(useAppStore.getState().activeWorktreeId).toBe(WS_1)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)

    for (const unsub of unsubs.splice(0)) {
      unsub()
    }
    useAppStore.setState(initialStoreState, true)

    // 2. Single-claim paired workspace window rejects a host-mismatched local selection with the same key.
    const pairedSingleWin = 'win-single-paired'
    stubWindowIdentity(pairedSingleWin, 'workspace')
    useAppStore.setState({ folderWorkspaces: [makeFolder(TWIN_FOLDER_ID, PAIRED_HOST)] })
    const pairedSingleSnapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: pairedSingleWin,
          claims: [{ kind: 'workspace', hostId: PAIRED_HOST, workspaceKey: TWIN_FOLDER_KEY }]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(PAIRED_HOST, TWIN_FOLDER_KEY)]: pairedSingleWin
      }
    }
    setWindowOwnershipSnapshot(pairedSingleSnapshot, { hydrated: true })
    const mismatchedHostSession: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      activeWorktreeId: TWIN_FOLDER_KEY,
      activeWorkspaceKey: TWIN_FOLDER_KEY,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID
    }
    hydrateAndSync(mismatchedHostSession, unsubs, {
      additionalValidWorkspaceKeys: [TWIN_FOLDER_KEY]
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(TWIN_FOLDER_KEY)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(PAIRED_HOST)

    for (const unsub of unsubs.splice(0)) {
      unsub()
    }
    useAppStore.setState(initialStoreState, true)

    // 3. Multi-claim window holding both local and paired twins keeps the projected paired twin host instead of claim 0's local host.
    const twinWin = 'win-twin-multi'
    stubWindowIdentity(twinWin, 'workspace')
    useAppStore.setState({
      folderWorkspaces: [
        makeFolder(TWIN_FOLDER_ID, LOCAL_EXECUTION_HOST_ID),
        makeFolder(TWIN_FOLDER_ID, PAIRED_HOST)
      ]
    })
    const twinOwners: Record<string, string> = {
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, TWIN_FOLDER_KEY)]: twinWin,
      [workspaceIdentityOf(PAIRED_HOST, TWIN_FOLDER_KEY)]: twinWin
    }
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: twinWin,
            claims: [
              { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: TWIN_FOLDER_KEY },
              { kind: 'workspace', hostId: PAIRED_HOST, workspaceKey: TWIN_FOLDER_KEY }
            ]
          }
        ],
        ownerByWorkspace: twinOwners
      },
      { hydrated: true }
    )
    const twinProjected = projectWindowSessionForRead(
      makeStoredSession([TWIN_FOLDER_KEY]),
      LOCAL_EXECUTION_HOST_ID,
      twinWin,
      (ws) => twinOwners[ws] ?? MAIN_WINDOW_KEY,
      true,
      {
        activeWorkspace: { hostId: PAIRED_HOST, workspaceKey: TWIN_FOLDER_KEY },
        activeRepoId: null
      }
    )
    hydrateAndSync(twinProjected, unsubs, { additionalValidWorkspaceKeys: [TWIN_FOLDER_KEY] })
    expect(useAppStore.getState().activeWorktreeId).toBe(TWIN_FOLDER_KEY)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(PAIRED_HOST)

    for (const unsub of unsubs.splice(0)) {
      unsub()
    }
    useAppStore.setState(initialStoreState, true)

    // 4. Multi-claim paired workspace window with the second paired claim active.
    const pairedMultiWin = 'win-paired-multi'
    const pairedFolder1 = '33333333-3333-4444-8555-666666666661'
    const pairedFolder2 = '33333333-3333-4444-8555-666666666662'
    const pairedKey1 = folderWorkspaceKey(pairedFolder1)
    const pairedKey2 = folderWorkspaceKey(pairedFolder2)
    stubWindowIdentity(pairedMultiWin, 'workspace')
    useAppStore.setState({
      folderWorkspaces: [
        makeFolder(pairedFolder1, PAIRED_HOST),
        makeFolder(pairedFolder2, PAIRED_HOST)
      ]
    })
    const pairedMultiOwners: Record<string, string> = {
      [workspaceIdentityOf(PAIRED_HOST, pairedKey1)]: pairedMultiWin,
      [workspaceIdentityOf(PAIRED_HOST, pairedKey2)]: pairedMultiWin
    }
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: pairedMultiWin,
            claims: [
              { kind: 'workspace', hostId: PAIRED_HOST, workspaceKey: pairedKey1 },
              { kind: 'workspace', hostId: PAIRED_HOST, workspaceKey: pairedKey2 }
            ]
          }
        ],
        ownerByWorkspace: pairedMultiOwners
      },
      { hydrated: true }
    )
    const pairedMultiProjected = projectWindowSessionForRead(
      makeStoredSession([pairedKey1, pairedKey2]),
      PAIRED_HOST,
      pairedMultiWin,
      (ws) => pairedMultiOwners[ws] ?? MAIN_WINDOW_KEY,
      true,
      { activeWorkspace: { hostId: PAIRED_HOST, workspaceKey: pairedKey2 }, activeRepoId: null }
    )
    hydrateAndSync(pairedMultiProjected, unsubs, {
      additionalValidWorkspaceKeys: [pairedKey1, pairedKey2]
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(pairedKey2)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(PAIRED_HOST)
  })

  it('keeps an owned lineage child workspace active across reload of a single-claim workspace window', () => {
    const winKey = 'win-lineage-ws'
    stubWindowIdentity(winKey, 'workspace')
    seedLocalCatalog()

    const ownerByWorkspace: Record<string, string> = {
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_1)]: winKey,
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_2)]: winKey
    }
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: winKey,
            claims: [{ kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 }]
          }
        ],
        ownerByWorkspace
      },
      { hydrated: true }
    )

    const projected = projectWindowSessionForRead(
      makeStoredSession([WS_1, WS_2, WS_MAIN]),
      LOCAL_EXECUTION_HOST_ID,
      winKey,
      (ws) => ownerByWorkspace[ws] ?? MAIN_WINDOW_KEY,
      true,
      {
        activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 },
        activeRepoId: REPO_ID
      }
    )

    hydrateAndSync(projected, unsubs)

    expect(useAppStore.getState().activeWorktreeId).toBe(WS_2)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
  })

  it('keeps tab windows tied to their group claim on reload', () => {
    const tabWin = 'win-tab'
    stubWindowIdentity(tabWin, 'tab')
    seedLocalCatalog()

    const ws1Identity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_1)
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: tabWin,
            claims: [
              {
                kind: 'group',
                hostId: LOCAL_EXECUTION_HOST_ID,
                workspaceKey: WS_1,
                groupId: GROUP_ID
              }
            ]
          }
        ],
        ownerByWorkspace: {}
      },
      { hydrated: true }
    )

    const shareOf = (windowKey: string, ws: string): WorkspaceShare =>
      windowKey === tabWin && ws === ws1Identity
        ? { kind: 'groups', groupIds: new Set([GROUP_ID]) }
        : { kind: 'none' }

    const stored = makeStoredSession([WS_1, WS_2])
    const projected = projectWindowSessionForRead(
      stored,
      LOCAL_EXECUTION_HOST_ID,
      tabWin,
      () => MAIN_WINDOW_KEY,
      true,
      {
        activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 },
        activeRepoId: REPO_ID
      },
      shareOf
    )

    hydrateAndSync(projected, unsubs)

    expect(useAppStore.getState().activeWorktreeId).toBe(WS_1)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
  })

  it('keeps a project window on its projected non-first worktree across reload and restart', () => {
    const projWin = 'win-project'
    stubWindowIdentity(projWin, 'project')
    seedLocalCatalog()

    const persistedPayload = encodeWindowOwnershipPayload({
      v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
      claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: REPO_ID }],
      view: {
        activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_3 },
        activeRepoId: REPO_ID
      }
    })
    const restored = restoreOwnershipFromPersistedRecords(
      [{ windowKey: projWin, kind: 'project', payload: persistedPayload }],
      {
        registeredProjects: new Set([projectIdentityOf(LOCAL_EXECUTION_HOST_ID, REPO_ID)]),
        existingFolderWorkspaces: new Set()
      },
      [
        makeWorktree({
          id: WS_1,
          hostId: LOCAL_EXECUTION_HOST_ID,
          repoId: REPO_ID,
          path: '/work/alpha-1'
        }),
        makeWorktree({
          id: WS_2,
          hostId: LOCAL_EXECUTION_HOST_ID,
          repoId: REPO_ID,
          path: '/work/alpha-2'
        }),
        makeWorktree({
          id: WS_3,
          hostId: LOCAL_EXECUTION_HOST_ID,
          repoId: REPO_ID,
          path: '/work/alpha-3'
        })
      ]
    )
    setWindowOwnershipSnapshot(restored.snapshot, { hydrated: true })

    const projected = projectWindowSessionForRead(
      makeStoredSession([WS_1, WS_2, WS_3]),
      LOCAL_EXECUTION_HOST_ID,
      projWin,
      restored.ownerOf,
      restored.hasSecondaryClaims,
      restored.viewOf(projWin)
    )

    hydrateAndSync(projected, unsubs)

    expect(useAppStore.getState().activeWorktreeId).toBe(WS_3)
    expect(useAppStore.getState().activeWorkspaceKey).toBe(worktreeWorkspaceKey(WS_3))
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
  })
})
