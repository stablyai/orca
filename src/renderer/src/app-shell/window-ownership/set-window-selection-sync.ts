import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { mayBePickedAutomatically } from '@/lib/workspace/activation/automatic-workspace-pick'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  isWorkspacePausedForMove,
  onWorkspacesPausedForMoveResumed
} from '@/lib/workspace/sleep/move-paused-workspaces'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import {
  currentWindowBotClaims,
  currentWindowKey,
  currentWindowWorkspaceClaims,
  isProjectWindow,
  isSecondarySidebarWindow,
  isWorkspaceOwnedByThisWindow,
  releaseWindowItem,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { readHostBots, subscribeToBotChanges } from '@/lib/bot-catalog'
import { readBotHostListed, readBotHostState } from '@/lib/bot-catalog-snapshot'
import {
  readBotGroupHostListed,
  readBotGroupsOnHost,
  subscribeToBotGroupChanges
} from '@/lib/bot-group-catalog-snapshot'
import { isBotHostDown } from '@/lib/bot-host-views'
import { botHostTarget } from '@/lib/bot-hosts'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type {
  BotWindowClaim,
  WorkspaceWindowClaim
} from '#shared/window-ownership/window-claim-types'
import type { Worktree } from '#shared/worktree/types'
import { rekeyActiveSelectionForMigratedLocalWorktrees } from './rekey-migrated-local-selection'

function pickOwnedWorktree(
  state: AppState,
  excludedId: string | null
): { readonly id: string; readonly hostId: ExecutionHostId | null } | null {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const lastVisited = state.lastVisitedAtByWorktreeId
  const candidates: Worktree[] = []
  for (const list of Object.values(worktreesByRepo)) {
    for (const worktree of list) {
      if (
        worktree.id === excludedId ||
        worktree.isArchived ||
        !mayBePickedAutomatically(state, worktree) ||
        !isWorkspaceOwnedByThisWindow(worktree.id, worktree.hostId)
      ) {
        continue
      }
      candidates.push(worktree)
    }
  }
  if (candidates.length === 0) {
    return null
  }
  candidates.sort((a, b) => {
    const timeDiff =
      (getWorktreeVisitTimestamp(lastVisited, b) ?? 0) -
      (getWorktreeVisitTimestamp(lastVisited, a) ?? 0)
    if (timeDiff !== 0) {
      return timeDiff
    }
    return Number(Boolean(a.isMainWorktree)) - Number(Boolean(b.isMainWorktree))
  })
  const best = candidates[0]
  return best ? { id: best.id, hostId: best.hostId ?? null } : null
}

const botClaimKey = (claim: BotWindowClaim): string => `${claim.hostId}|${claim.botId}`

/** Main cannot verify remote or shared bots at restore; only their host's finished read proves one gone. */
function isBotGoneFromItsHost(claim: BotWindowClaim): boolean {
  if (claim.hostId === LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  const hostGroups = readBotGroupsOnHost(claim.hostId)
  return (
    readBotHostState(claim.hostId) === 'live' &&
    readBotHostListed(claim.hostId) &&
    readBotGroupHostListed(claim.hostId) &&
    hostGroups !== undefined &&
    !readHostBots(claim.hostId).some((entry) => entry.id === claim.botId) &&
    !hostGroups.some((entry) => entry.id === claim.botId)
  )
}

function releaseGoneBot(claim: BotWindowClaim, releasedBotKeys: Set<string>): void {
  const claimKey = botClaimKey(claim)
  if (releasedBotKeys.has(claimKey)) {
    return
  }
  releasedBotKeys.add(claimKey)
  // Nobody asked for this move.
  void releaseWindowItem(currentWindowKey(), claim, { select: false }).then(
    (ok) => {
      if (!ok) {
        releasedBotKeys.delete(claimKey)
      }
    },
    (error: unknown) => {
      releasedBotKeys.delete(claimKey)
      console.warn('[ownership] Release missing remote bot claim failed:', error)
    }
  )
}

/** Asks a reachable host for its workspaces once, so a later pass can find the bot's home. */
function requestBotHome(
  state: AppState,
  claim: BotWindowClaim,
  requestedHomeFetchKeys: Set<string>
): void {
  const fetchKey = `${claim.hostId}|${claim.homeWorkspaceKey}`
  if (
    claim.hostId === LOCAL_EXECUTION_HOST_ID ||
    isBotHostDown(claim.hostId) ||
    requestedHomeFetchKeys.has(fetchKey)
  ) {
    return
  }
  requestedHomeFetchKeys.add(fetchKey)
  void state
    .fetchFolderWorkspaces({
      runtimeEnvironmentId: runtimeTargetEnvironmentId(botHostTarget(claim.hostId))
    })
    .catch(() => {
      requestedHomeFetchKeys.delete(fetchKey)
    })
}

const mayShowClaimedWorkspace = (workspaceKey: string, hostId: ExecutionHostId): boolean =>
  !isWorkspacePausedForMove(workspaceKey) && isWorkspaceOwnedByThisWindow(workspaceKey, hostId)

/** Opens the first claimed bot's home that is known here. Homes still unknown are requested on the way. */
function openClaimedBotHome(
  state: AppState,
  botClaims: readonly BotWindowClaim[],
  releasedBotKeys: ReadonlySet<string>,
  requestedHomeFetchKeys: Set<string>
): boolean {
  for (const claim of botClaims) {
    if (
      releasedBotKeys.has(botClaimKey(claim)) ||
      !mayShowClaimedWorkspace(claim.homeWorkspaceKey, claim.hostId)
    ) {
      continue
    }
    if (state.getKnownWorktreeById(claim.homeWorkspaceKey, claim.hostId)) {
      activateAndRevealWorkspace(claim.homeWorkspaceKey, {
        executionHostId: claim.hostId,
        revealInSidebar: false,
        // Home Chat is opened by BotHomeChat; never seed a bare terminal in a bot's home.
        providesInitialSurface: true
      })
      return true
    }
    requestBotHome(state, claim, requestedHomeFetchKeys)
  }
  return false
}

function openClaimedWorkspace(
  state: AppState,
  workspaceClaims: readonly WorkspaceWindowClaim[]
): boolean {
  const claim = workspaceClaims.find(
    ({ workspaceKey, hostId }) =>
      mayShowClaimedWorkspace(workspaceKey, hostId) &&
      state.getKnownWorktreeById(workspaceKey, hostId)
  )
  if (!claim) {
    return false
  }
  activateAndRevealWorkspace(claim.workspaceKey, {
    executionHostId: claim.hostId,
    revealInSidebar: false,
    fromOwnerRouting: true
  })
  return true
}

function openOwnedSuccessor(state: AppState): void {
  const successor = pickOwnedWorktree(state, state.activeWorktreeId)
  if (successor) {
    activateAndRevealWorkspace(successor.id, {
      ...(successor.hostId ? { executionHostId: successor.hostId } : {}),
      revealInSidebar: false
    })
  } else if (state.activeWorktreeId !== null) {
    state.setActiveWorktree(null)
  }
}

/**
 * Keep a set window (project, bot, or lineage-rooted workspace) pointed at a workspace it owns on boot or when
 * the active workspace moves out / is deleted. Bot windows default to the bot's home; workspace windows default to
 * their primary claimed workspace so child workers remain clickable while the root is the fallback.
 */
export function installSetWindowSelectionSync(unsubs: (() => void)[]): void {
  const projectWindow = isProjectWindow()
  const secondarySidebar = isSecondarySidebarWindow()
  if (!projectWindow && !secondarySidebar) {
    return
  }
  let syncing = false
  const releasedBotKeys = new Set<string>()
  const requestedHomeFetchKeys = new Set<string>()

  const selectOwnedWorkspace = (): void => {
    rekeyActiveSelectionForMigratedLocalWorktrees()
    const state = useAppStore.getState()
    if (!state.workspaceSessionReady) {
      return
    }
    const botClaims = secondarySidebar ? currentWindowBotClaims() : []
    const workspaceClaims = secondarySidebar ? currentWindowWorkspaceClaims() : []
    const onlyClaim = botClaims.length + workspaceClaims.length === 1
    for (const claim of botClaims) {
      if (isBotGoneFromItsHost(claim)) {
        releaseGoneBot(claim, releasedBotKeys)
        if (onlyClaim) {
          // Releasing a window's last claim closes the window.
          return
        }
      }
    }

    const activeId = state.activeWorktreeId
    if (
      activeId !== null &&
      isWorkspaceOwnedByThisWindow(activeId, state.activeWorkspaceExecutionHostId)
    ) {
      return
    }
    if (openClaimedBotHome(state, botClaims, releasedBotKeys, requestedHomeFetchKeys)) {
      return
    }
    if (workspaceClaims.length > 0 && botClaims.length === 0 && state.activeView !== 'terminal') {
      state.setActiveView('terminal')
    }
    if (!openClaimedWorkspace(state, workspaceClaims)) {
      openOwnedSuccessor(state)
    }
  }

  const reconcileSelection = (): void => {
    if (syncing) {
      return
    }
    syncing = true
    try {
      selectOwnedWorkspace()
    } finally {
      syncing = false
    }
  }

  const reconcile = (): void => runAsAutomaticWorkspaceOpen(reconcileSelection)

  const unsubSnapshot = subscribeWindowOwnershipSnapshot(reconcile)
  const unsubStore = useAppStore.subscribe((next, prev) => {
    if (
      next.workspaceSessionReady &&
      (!prev.workspaceSessionReady ||
        next.activeWorktreeId !== prev.activeWorktreeId ||
        (secondarySidebar && next.activeView !== prev.activeView) ||
        selectWorktreesByRepo(next) !== selectWorktreesByRepo(prev) ||
        (secondarySidebar && selectFolderWorkspaces(next) !== selectFolderWorkspaces(prev)))
    ) {
      reconcile()
    }
  })

  if (secondarySidebar) {
    unsubs.push(subscribeToBotChanges(reconcile), subscribeToBotGroupChanges(reconcile))
  }

  reconcile()
  unsubs.push(unsubSnapshot, unsubStore, onWorkspacesPausedForMoveResumed(reconcile))
}
