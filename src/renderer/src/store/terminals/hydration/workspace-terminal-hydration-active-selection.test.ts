// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../shared/repository/repo-types'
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
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { DetectedWorktree, Worktree } from '../../../../../shared/worktree/types'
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

const TAB_BY_WS: Record<string, string> = {
  [WS_1]: 'tab-alpha-1',
  [WS_2]: 'tab-alpha-2',
  [WS_3]: 'tab-alpha-3',
  [WS_MAIN]: 'tab-alpha-main',
  [TWIN_FOLDER_KEY]: 'tab-twin-folder'
}

const LOCAL_REPO: Repo = {
  id: REPO_ID,
  path: '/work/alpha',
  displayName: 'alpha',
  badgeColor: '#000',
  addedAt: 1,
  executionHostId: LOCAL_EXECUTION_HOST_ID
}

const PAIRED_REPO: Repo = {
  ...LOCAL_REPO,
  addedAt: 2,
  executionHostId: PAIRED_HOST
}

function stubWindowIdentity(
  windowKey: string,
  windowKind: 'workspace' | 'project' | 'tab' | 'main'
): void {
  vi.stubGlobal('window', { api: { ownership: { windowKey, windowKind } } })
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

function toDetected(worktree: Worktree): DetectedWorktree {
  return { ...worktree, ownership: 'orca-managed', selectedCheckout: false, visible: true }
}

function makeLocalWorktrees(): Worktree[] {
  return [
    makeWorktree({
      id: WS_1,
      repoId: REPO_ID,
      hostId: LOCAL_EXECUTION_HOST_ID,
      path: '/work/alpha-1',
      isMainWorktree: true
    }),
    makeWorktree({
      id: WS_2,
      repoId: REPO_ID,
      hostId: LOCAL_EXECUTION_HOST_ID,
      path: '/work/alpha-2'
    }),
    makeWorktree({
      id: WS_3,
      repoId: REPO_ID,
      hostId: LOCAL_EXECUTION_HOST_ID,
      path: '/work/alpha-3'
    }),
    makeWorktree({
      id: WS_MAIN,
      repoId: REPO_ID,
      hostId: LOCAL_EXECUTION_HOST_ID,
      path: '/work/alpha-main'
    })
  ]
}

function seedLocalCatalog(): void {
  useAppStore.setState({
    repos: [LOCAL_REPO],
    worktreesByRepo: { [REPO_ID]: makeLocalWorktrees() },
    folderWorkspaces: []
  })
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
    const tabId = TAB_BY_WS[ws] ?? `tab-ws-${index}`
    const filePath = `/work/${ws}/notes.ts`
    tabsByWorktree[ws] = [makeTab({ id: tabId, worktreeId: ws, ptyId: null, sortOrder: 0 })]
    activeTabIdByWorktree[ws] = tabId
    openFilesByWorktree[ws] = [
      { filePath, relativePath: 'notes.ts', worktreeId: ws, language: 'typescript' }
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

function setWorkspaceWindowClaims(
  windowKey: string,
  claims: readonly { readonly hostId: ExecutionHostId; readonly workspaceKey: string }[],
  extraOwned: readonly { readonly hostId: ExecutionHostId; readonly workspaceKey: string }[] = []
): Record<string, string> {
  const ownerByWorkspace: Record<string, string> = {}
  for (const item of [...claims, ...extraOwned]) {
    ownerByWorkspace[workspaceIdentityOf(item.hostId, item.workspaceKey)] = windowKey
  }
  const windowClaims: WindowClaim[] = claims.map((c) => ({ kind: 'workspace', ...c }))
  setWindowOwnershipSnapshot(
    { claims: [{ windowKey, claims: windowClaims }], ownerByWorkspace },
    { hydrated: true }
  )
  return ownerByWorkspace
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
    snapshot: { claims: pruned.windowClaims, ownerByWorkspace: ownerByWorkspaceRecord(applied) },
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

function resetBetweenCases(unsubs: (() => void)[]): void {
  for (const unsub of unsubs.splice(0)) {
    unsub()
  }
  useAppStore.setState(initialStoreState, true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
}

describe('workspace terminal hydration active workspace selection', () => {
  const unsubs: (() => void)[] = []

  beforeEach(() => resetBetweenCases(unsubs))

  afterEach(() => {
    resetBetweenCases(unsubs)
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

      const ownerByWorkspace = setWorkspaceWindowClaims(winKey, [
        { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 },
        { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 },
        { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_3 }
      ])
      const projected = projectWindowSessionForRead(
        makeStoredSession([WS_1, WS_2, WS_3, WS_MAIN]),
        LOCAL_EXECUTION_HOST_ID,
        winKey,
        (ws) => ownerByWorkspace[ws] ?? MAIN_WINDOW_KEY,
        true,
        {
          activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: activeWs },
          activeRepoId: REPO_ID
        }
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

      const persistedPayload = encodeWindowOwnershipPayload({
        v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
        claims: [
          { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 },
          { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 },
          { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_3 }
        ],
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
        makeLocalWorktrees()
      )
      setWindowOwnershipSnapshot(restored.snapshot, { hydrated: true })

      const projected = projectWindowSessionForRead(
        makeStoredSession([WS_1, WS_2, WS_3, WS_MAIN]),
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

    const ownerByWorkspace = setWorkspaceWindowClaims(winKey, [
      { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 },
      { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 }
    ])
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

    resetBetweenCases(unsubs)
    seedLocalCatalog()
    setWorkspaceWindowClaims(winKey, [
      { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 },
      { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 }
    ])

    // Unprojected session naming a workspace owned by main must still fall back to claim 0.
    hydrateAndSync(stored, unsubs)
    expect(useAppStore.getState().activeWorktreeId).toBe(WS_1)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
  })

  it('preserves single-claim workspace windows, paired multi-claim windows, and paired-host twins', () => {
    // 1. Single-claim local workspace window.
    const localWin = 'win-single-local'
    stubWindowIdentity(localWin, 'workspace')
    seedLocalCatalog()
    const localOwners = setWorkspaceWindowClaims(localWin, [
      { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 }
    ])
    hydrateAndSync(
      projectWindowSessionForRead(
        makeStoredSession([WS_1, WS_MAIN]),
        LOCAL_EXECUTION_HOST_ID,
        localWin,
        (ws) => localOwners[ws] ?? MAIN_WINDOW_KEY,
        true,
        {
          activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 },
          activeRepoId: REPO_ID
        }
      ),
      unsubs
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(WS_1)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)

    resetBetweenCases(unsubs)

    // 2. Single-claim paired workspace window rejects a host-mismatched local selection with the same key.
    const pairedSingleWin = 'win-single-paired'
    stubWindowIdentity(pairedSingleWin, 'workspace')
    useAppStore.setState({ folderWorkspaces: [makeFolder(TWIN_FOLDER_ID, PAIRED_HOST)] })
    setWorkspaceWindowClaims(pairedSingleWin, [
      { hostId: PAIRED_HOST, workspaceKey: TWIN_FOLDER_KEY }
    ])
    hydrateAndSync(
      {
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: TWIN_FOLDER_KEY,
        activeWorkspaceKey: TWIN_FOLDER_KEY,
        activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID
      },
      unsubs,
      { additionalValidWorkspaceKeys: [TWIN_FOLDER_KEY] }
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(TWIN_FOLDER_KEY)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(PAIRED_HOST)

    resetBetweenCases(unsubs)

    // 3. Multi-claim window holding both local and paired twins keeps the projected paired twin host.
    const twinWin = 'win-twin-multi'
    stubWindowIdentity(twinWin, 'workspace')
    useAppStore.setState({
      folderWorkspaces: [
        makeFolder(TWIN_FOLDER_ID, LOCAL_EXECUTION_HOST_ID),
        makeFolder(TWIN_FOLDER_ID, PAIRED_HOST)
      ]
    })
    const twinOwners = setWorkspaceWindowClaims(twinWin, [
      { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: TWIN_FOLDER_KEY },
      { hostId: PAIRED_HOST, workspaceKey: TWIN_FOLDER_KEY }
    ])
    hydrateAndSync(
      projectWindowSessionForRead(
        makeStoredSession([TWIN_FOLDER_KEY]),
        LOCAL_EXECUTION_HOST_ID,
        twinWin,
        (ws) => twinOwners[ws] ?? MAIN_WINDOW_KEY,
        true,
        {
          activeWorkspace: { hostId: PAIRED_HOST, workspaceKey: TWIN_FOLDER_KEY },
          activeRepoId: null
        }
      ),
      unsubs,
      { additionalValidWorkspaceKeys: [TWIN_FOLDER_KEY] }
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(TWIN_FOLDER_KEY)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(PAIRED_HOST)

    resetBetweenCases(unsubs)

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
    const pairedMultiOwners = setWorkspaceWindowClaims(pairedMultiWin, [
      { hostId: PAIRED_HOST, workspaceKey: pairedKey1 },
      { hostId: PAIRED_HOST, workspaceKey: pairedKey2 }
    ])
    hydrateAndSync(
      projectWindowSessionForRead(
        makeStoredSession([pairedKey1, pairedKey2]),
        PAIRED_HOST,
        pairedMultiWin,
        (ws) => pairedMultiOwners[ws] ?? MAIN_WINDOW_KEY,
        true,
        { activeWorkspace: { hostId: PAIRED_HOST, workspaceKey: pairedKey2 }, activeRepoId: null }
      ),
      unsubs,
      { additionalValidWorkspaceKeys: [pairedKey1, pairedKey2] }
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(pairedKey2)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(PAIRED_HOST)
  })

  it('keeps an owned lineage child workspace active across reload of a single-claim workspace window', () => {
    const winKey = 'win-lineage-ws'
    stubWindowIdentity(winKey, 'workspace')
    seedLocalCatalog()

    const ownerByWorkspace = setWorkspaceWindowClaims(
      winKey,
      [{ hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 }],
      [{ hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 }]
    )
    hydrateAndSync(
      projectWindowSessionForRead(
        makeStoredSession([WS_1, WS_2, WS_MAIN]),
        LOCAL_EXECUTION_HOST_ID,
        winKey,
        (ws) => ownerByWorkspace[ws] ?? MAIN_WINDOW_KEY,
        true,
        {
          activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 },
          activeRepoId: REPO_ID
        }
      ),
      unsubs
    )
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

    hydrateAndSync(
      projectWindowSessionForRead(
        makeStoredSession([WS_1, WS_2]),
        LOCAL_EXECUTION_HOST_ID,
        tabWin,
        () => MAIN_WINDOW_KEY,
        true,
        {
          activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 },
          activeRepoId: REPO_ID
        },
        shareOf
      ),
      unsubs
    )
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
      makeLocalWorktrees().slice(0, 3)
    )
    setWindowOwnershipSnapshot(restored.snapshot, { hydrated: true })

    hydrateAndSync(
      projectWindowSessionForRead(
        makeStoredSession([WS_1, WS_2, WS_3]),
        LOCAL_EXECUTION_HOST_ID,
        projWin,
        restored.ownerOf,
        restored.hasSecondaryClaims,
        restored.viewOf(projWin)
      ),
      unsubs
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(WS_3)
    expect(useAppStore.getState().activeWorkspaceKey).toBe(worktreeWorkspaceKey(WS_3))
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
  })

  it.each([
    { label: 'paired catalog row', withPairedCatalogRow: true },
    { label: 'paired session placeholder', withPairedCatalogRow: false }
  ])(
    'falls back to the primary local claim after restart when the active local second claim was removed and only a $label remains',
    ({ withPairedCatalogRow }) => {
      const winKey = `win-restart-removed-local-${withPairedCatalogRow ? 'row' : 'placeholder'}`
      stubWindowIdentity(winKey, 'workspace')

      const localWs1 = makeLocalWorktrees()[0]
      const pairedWs2 = makeWorktree({
        id: WS_2,
        repoId: REPO_ID,
        hostId: PAIRED_HOST,
        runtimeOwnerEnvironmentId: 'paired-box',
        path: '/work/alpha-2'
      })
      useAppStore.setState({
        repos: withPairedCatalogRow ? [LOCAL_REPO, PAIRED_REPO] : [LOCAL_REPO],
        worktreesByRepo: { [REPO_ID]: withPairedCatalogRow ? [localWs1, pairedWs2] : [localWs1] },
        detectedWorktreesByRepo: {
          [REPO_ID]: {
            repoId: REPO_ID,
            worktrees: [toDetected(localWs1)],
            authoritative: true,
            source: 'git'
          }
        },
        folderWorkspaces: []
      })

      const persistedPayload = encodeWindowOwnershipPayload({
        v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
        claims: [
          { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 },
          { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 }
        ],
        view: {
          activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 },
          activeRepoId: REPO_ID
        }
      })
      const restored = restoreOwnershipFromPersistedRecords(
        [{ windowKey: winKey, kind: 'workspace', payload: persistedPayload }],
        {
          registeredProjects: new Set([projectIdentityOf(LOCAL_EXECUTION_HOST_ID, REPO_ID)]),
          existingFolderWorkspaces: new Set()
        },
        withPairedCatalogRow ? [localWs1, pairedWs2] : [localWs1]
      )
      setWindowOwnershipSnapshot(restored.snapshot, { hydrated: true })

      const projected = projectWindowSessionForRead(
        makeStoredSession([WS_1, WS_2]),
        LOCAL_EXECUTION_HOST_ID,
        winKey,
        restored.ownerOf,
        restored.hasSecondaryClaims,
        restored.viewOf(winKey)
      )
      expect(projected.activeWorktreeId).toBe(WS_2)
      expect(projected.activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)

      hydrateAndSync(
        projected,
        unsubs,
        withPairedCatalogRow
          ? undefined
          : { runtimeHostIdByWorkspaceSessionKey: { [WS_2]: PAIRED_HOST } }
      )

      expect(useAppStore.getState().activeWorktreeId).toBe(WS_1)
      expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
    }
  )

  it('preserves tolerance for inconclusive local scans and offline paired hosts during workspace window restart', () => {
    const localWs1 = makeLocalWorktrees()[0]

    // 1. Inconclusive local scan (metadata fallback omitting WS_2) keeps persisted active WS_2.
    const inconclusiveWin = 'win-inconclusive-local'
    stubWindowIdentity(inconclusiveWin, 'workspace')
    useAppStore.setState({
      repos: [LOCAL_REPO],
      worktreesByRepo: { [REPO_ID]: [localWs1] },
      detectedWorktreesByRepo: {
        [REPO_ID]: {
          repoId: REPO_ID,
          worktrees: [toDetected(localWs1)],
          authoritative: false,
          source: 'metadata-fallback'
        }
      },
      folderWorkspaces: []
    })
    const inconclusiveOwners = setWorkspaceWindowClaims(inconclusiveWin, [
      { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 },
      { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 }
    ])
    hydrateAndSync(
      projectWindowSessionForRead(
        makeStoredSession([WS_1, WS_2]),
        LOCAL_EXECUTION_HOST_ID,
        inconclusiveWin,
        (ws) => inconclusiveOwners[ws] ?? MAIN_WINDOW_KEY,
        true,
        {
          activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_2 },
          activeRepoId: REPO_ID
        }
      ),
      unsubs
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(WS_2)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)

    resetBetweenCases(unsubs)

    // 2. Offline paired host with a paired session placeholder keeps projected paired WS_2 even when local's authoritative scan lists only WS_1.
    const offlinePairedWin = 'win-offline-paired'
    stubWindowIdentity(offlinePairedWin, 'workspace')
    useAppStore.setState({
      repos: [LOCAL_REPO],
      worktreesByRepo: { [REPO_ID]: [localWs1] },
      detectedWorktreesByRepo: {
        [REPO_ID]: {
          repoId: REPO_ID,
          worktrees: [toDetected(localWs1)],
          authoritative: true,
          source: 'git'
        }
      },
      folderWorkspaces: []
    })
    const offlinePairedOwners = setWorkspaceWindowClaims(offlinePairedWin, [
      { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_1 },
      { hostId: PAIRED_HOST, workspaceKey: WS_2 }
    ])
    hydrateAndSync(
      projectWindowSessionForRead(
        makeStoredSession([WS_1, WS_2]),
        LOCAL_EXECUTION_HOST_ID,
        offlinePairedWin,
        (ws) => offlinePairedOwners[ws] ?? MAIN_WINDOW_KEY,
        true,
        { activeWorkspace: { hostId: PAIRED_HOST, workspaceKey: WS_2 }, activeRepoId: REPO_ID }
      ),
      unsubs,
      { runtimeHostIdByWorkspaceSessionKey: { [WS_2]: PAIRED_HOST } }
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(WS_2)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(PAIRED_HOST)
  })

  it('resolves a hostless paired folder from its partition server only when no local row has that id', () => {
    stubWindowIdentity(MAIN_WINDOW_KEY, 'main')
    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      activeWorktreeId: TWIN_FOLDER_KEY,
      activeWorkspaceKey: TWIN_FOLDER_KEY,
      activeWorkspaceExecutionHostId: null
    }
    const options = {
      additionalValidWorkspaceKeys: [TWIN_FOLDER_KEY],
      runtimeHostIdByWorkspaceSessionKey: { [TWIN_FOLDER_KEY]: PAIRED_HOST }
    }

    useAppStore.setState({ folderWorkspaces: [] })
    hydrateAndSync(session, unsubs, options)
    expect(useAppStore.getState().activeWorktreeId).toBe(TWIN_FOLDER_KEY)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(PAIRED_HOST)

    resetBetweenCases(unsubs)

    stubWindowIdentity(MAIN_WINDOW_KEY, 'main')
    useAppStore.setState({
      folderWorkspaces: [makeFolder(TWIN_FOLDER_ID, LOCAL_EXECUTION_HOST_ID)]
    })
    hydrateAndSync(session, unsubs, options)
    expect(useAppStore.getState().activeWorktreeId).toBe(TWIN_FOLDER_KEY)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBeNull()
  })
})
