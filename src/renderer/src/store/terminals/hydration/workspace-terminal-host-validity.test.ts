// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  resolveWindowClaimMembershipRoots
} from '../../../../../shared/window-ownership/project-membership-roots'
import { pruneRestoredWindowClaims } from '../../../../../shared/window-ownership/window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  encodeWindowOwnershipPayload,
  hasMembershipClaim,
  projectIdentityOf,
  type WindowClaim
} from '../../../../../shared/window-ownership/window-claims'
import {
  desiredOwners,
  ownerByWorkspaceRecord
} from '../../../../../shared/window-ownership/window-owner-resolution'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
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

const REPO_ID = 'repo-twin'
const WS_A = `${REPO_ID}::/work/a`
const WS_B = `${REPO_ID}::/work/b`
const PAIRED_HOST: ExecutionHostId = 'runtime:paired-box'

const LOCAL_REPO: Repo = {
  id: REPO_ID,
  path: '/work',
  displayName: 'twin',
  badgeColor: '#000',
  addedAt: 1,
  executionHostId: LOCAL_EXECUTION_HOST_ID
}

const PAIRED_REPO: Repo = {
  ...LOCAL_REPO,
  addedAt: 2,
  executionHostId: PAIRED_HOST
}

function toDetected(worktree: Worktree): DetectedWorktree {
  return { ...worktree, ownership: 'orca-managed', selectedCheckout: false, visible: true }
}

function makeStoredSession(workspaces: readonly string[]): WorkspaceSessionState {
  const tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] = {}
  const activeTabIdByWorktree: Record<string, string | null> = {}
  workspaces.forEach((ws, index) => {
    const tabId = `tab-twin-${index}`
    tabsByWorktree[ws] = [makeTab({ id: tabId, worktreeId: ws, ptyId: null, sortOrder: 0 })]
    activeTabIdByWorktree[ws] = tabId
  })
  return {
    ...getDefaultWorkspaceSession(),
    activeRepoId: REPO_ID,
    tabsByWorktree,
    activeTabIdByWorktree
  }
}

function stubWorkspaceWindow(windowKey: string): void {
  vi.stubGlobal('window', { api: { ownership: { windowKey, windowKind: 'workspace' } } })
}

function restoreAndHydrate(params: {
  readonly windowKey: string
  readonly claims: readonly WindowClaim[]
  readonly activeWorkspace: { readonly hostId: ExecutionHostId; readonly workspaceKey: string }
  readonly catalogRows: readonly Worktree[]
  readonly sessionWorkspaces: readonly string[]
  readonly runtimeHostIdByWorkspaceSessionKey?: Record<string, ExecutionHostId>
  readonly unsubs: (() => void)[]
}): void {
  const {
    windowKey,
    claims,
    activeWorkspace,
    catalogRows,
    sessionWorkspaces,
    runtimeHostIdByWorkspaceSessionKey,
    unsubs
  } = params
  const payload = encodeWindowOwnershipPayload({
    v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
    claims: [...claims],
    view: { activeWorkspace, activeRepoId: REPO_ID }
  })
  const pruned = pruneRestoredWindowClaims([{ windowKey, kind: 'workspace', payload }], {
    registeredProjects: new Set([projectIdentityOf(LOCAL_EXECUTION_HOST_ID, REPO_ID)]),
    existingFolderWorkspaces: new Set()
  })
  const roots = hasMembershipClaim(pruned.windowClaims)
    ? resolveWindowClaimMembershipRoots({ rows: catalogRows }, pruned.windowClaims)
    : EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
  const applied = desiredOwners(pruned.windowClaims, catalogRows, roots)
  const view = pruned.restorable.find((entry) => entry.windowKey === windowKey)?.payload.view
  setWindowOwnershipSnapshot(
    { claims: pruned.windowClaims, ownerByWorkspace: ownerByWorkspaceRecord(applied) },
    { hydrated: true }
  )

  const projected = projectWindowSessionForRead(
    makeStoredSession(sessionWorkspaces),
    PAIRED_HOST,
    windowKey,
    (ws) => applied.get(ws) ?? MAIN_WINDOW_KEY,
    pruned.windowClaims.length > 0,
    view
  )
  expect(projected.activeWorktreeId).toBe(activeWorkspace.workspaceKey)
  expect(projected.activeWorkspaceExecutionHostId).toBe(activeWorkspace.hostId)

  const store = useAppStore.getState()
  store.hydrateWorkspaceSession(
    projected,
    runtimeHostIdByWorkspaceSessionKey ? { runtimeHostIdByWorkspaceSessionKey } : undefined
  )
  store.hydrateTabsSession(projected)
  store.hydrateEditorSession(projected)
  installWindowOwnershipSelectionSync(unsubs)
  installSetWindowSelectionSync(unsubs)
  useAppStore.setState({ workspaceSessionReady: true })
}

describe('hydrated workspace host validity with paired and local twins', () => {
  const unsubs: (() => void)[] = []

  const reset = (): void => {
    for (const unsub of unsubs.splice(0)) {
      unsub()
    }
    useAppStore.setState(initialStoreState, true)
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  }

  beforeEach(reset)
  afterEach(() => {
    reset()
    vi.unstubAllGlobals()
  })

  it.each([
    {
      label: 'without cached paired repo metadata',
      withCachedPairedRepo: false,
      mixedLocalClaim: false
    },
    {
      label: 'with cached paired repo metadata',
      withCachedPairedRepo: true,
      mixedLocalClaim: false
    },
    {
      label: 'in a mixed-claim window with local twin also claimed',
      withCachedPairedRepo: false,
      mixedLocalClaim: true
    }
  ])(
    'keeps active paired second claim B when paired host is offline and only B has a local twin ($label)',
    ({ withCachedPairedRepo, mixedLocalClaim }) => {
      const winKey = 'win-offline-paired-twin-b'
      stubWorkspaceWindow(winKey)

      const localB = makeWorktree({
        id: WS_B,
        repoId: REPO_ID,
        hostId: LOCAL_EXECUTION_HOST_ID,
        path: '/work/b'
      })
      useAppStore.setState({
        repos: withCachedPairedRepo ? [LOCAL_REPO, PAIRED_REPO] : [LOCAL_REPO],
        worktreesByRepo: { [REPO_ID]: [localB] },
        detectedWorktreesByRepo: {
          [REPO_ID]: {
            repoId: REPO_ID,
            worktrees: [toDetected(localB)],
            authoritative: true,
            source: 'git'
          }
        },
        folderWorkspaces: []
      })

      const claims: WindowClaim[] = [
        { kind: 'workspace', hostId: PAIRED_HOST, workspaceKey: WS_A },
        { kind: 'workspace', hostId: PAIRED_HOST, workspaceKey: WS_B }
      ]
      if (mixedLocalClaim) {
        claims.push({ kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_B })
      }

      // Placeholder generation creates paired A (missing locally) and skips paired B (bare ID exists locally).
      // In the mixed-claim case, local wins contention on B so runtimeHostIdByWorkspaceSessionKey only names A.
      restoreAndHydrate({
        windowKey: winKey,
        claims,
        activeWorkspace: { hostId: PAIRED_HOST, workspaceKey: WS_B },
        catalogRows: [localB],
        sessionWorkspaces: [WS_A, WS_B],
        runtimeHostIdByWorkspaceSessionKey: mixedLocalClaim
          ? { [WS_A]: PAIRED_HOST }
          : { [WS_A]: PAIRED_HOST, [WS_B]: PAIRED_HOST },
        unsubs
      })

      const state = useAppStore.getState()
      expect(state.activeWorktreeId).toBe(WS_B)
      expect(state.activeWorkspaceKey).toBe(worktreeWorkspaceKey(WS_B))
      expect(state.activeWorkspaceExecutionHostId).toBe(PAIRED_HOST)
    }
  )

  it('handles online paired window with local twin of B: keeps B when live on paired host and falls back to A when B is removed on paired host', () => {
    const localB = makeWorktree({
      id: WS_B,
      repoId: REPO_ID,
      hostId: LOCAL_EXECUTION_HOST_ID,
      path: '/work/b'
    })
    const pairedA = makeWorktree({
      id: WS_A,
      repoId: REPO_ID,
      hostId: PAIRED_HOST,
      runtimeOwnerEnvironmentId: 'paired-box',
      path: '/work/a'
    })
    const pairedB = makeWorktree({
      id: WS_B,
      repoId: REPO_ID,
      hostId: PAIRED_HOST,
      runtimeOwnerEnvironmentId: 'paired-box',
      path: '/work/b'
    })
    const claims: WindowClaim[] = [
      { kind: 'workspace', hostId: PAIRED_HOST, workspaceKey: WS_A },
      { kind: 'workspace', hostId: PAIRED_HOST, workspaceKey: WS_B }
    ]

    // 1. Online paired host has both paired A and paired B (plus local twin of B): keeps paired B.
    const onlineWin = 'win-online-paired-twin-b'
    stubWorkspaceWindow(onlineWin)
    useAppStore.setState({
      repos: [LOCAL_REPO, PAIRED_REPO],
      worktreesByRepo: { [REPO_ID]: [localB, pairedA, pairedB] },
      detectedWorktreesByRepo: {
        [REPO_ID]: {
          repoId: REPO_ID,
          worktrees: [toDetected(localB), toDetected(pairedA), toDetected(pairedB)],
          authoritative: true,
          source: 'git'
        }
      },
      folderWorkspaces: []
    })
    restoreAndHydrate({
      windowKey: onlineWin,
      claims,
      activeWorkspace: { hostId: PAIRED_HOST, workspaceKey: WS_B },
      catalogRows: [localB, pairedA, pairedB],
      sessionWorkspaces: [WS_A, WS_B],
      unsubs
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(WS_B)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(PAIRED_HOST)

    reset()

    // 2. Online paired host removed paired B (real catalog has only paired A, plus local twin of B): falls back to paired A.
    const removedWin = 'win-online-paired-removed-b'
    stubWorkspaceWindow(removedWin)
    useAppStore.setState({
      repos: [LOCAL_REPO, PAIRED_REPO],
      worktreesByRepo: { [REPO_ID]: [localB, pairedA] },
      detectedWorktreesByRepo: {
        [REPO_ID]: {
          repoId: REPO_ID,
          worktrees: [toDetected(localB), toDetected(pairedA)],
          authoritative: true,
          source: 'git'
        }
      },
      folderWorkspaces: []
    })
    restoreAndHydrate({
      windowKey: removedWin,
      claims,
      activeWorkspace: { hostId: PAIRED_HOST, workspaceKey: WS_B },
      catalogRows: [localB, pairedA],
      sessionWorkspaces: [WS_A, WS_B],
      unsubs
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(WS_A)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(PAIRED_HOST)
  })
})
