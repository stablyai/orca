import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import {
  currentWindowBotClaims,
  currentWindowKey,
  currentWindowWorkspaceClaims,
  isBotWindow,
  isSetWindow,
  isWorkspaceOwnedByThisWindow,
  isWorkspaceWindow,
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
import { openMovedInBotGroupOnce } from './open-moved-in-bot-group'
import { isBotHostDown } from '@/lib/bot-host-views'
import { botHostTarget } from '@/lib/bot-hosts'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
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
        isWorktreeRetiredByRemoval(worktree) ||
        getDeleteStateForWorktreeHost(worktree, state.deleteStateByWorktreeId)?.isDeleting ||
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

/**
 * Keep a set window (project, bot, or lineage-rooted workspace) pointed at a workspace it owns on boot or when
 * the active workspace moves out / is deleted. Bot windows default to the bot's home; workspace windows default to
 * their primary claimed workspace so child workers remain clickable while the root is the fallback.
 */
export function installSetWindowSelectionSync(unsubs: (() => void)[]): void {
  if (!isSetWindow() && !isWorkspaceWindow()) {
    return
  }
  const botWindow = isBotWindow()
  const workspaceWindow = isWorkspaceWindow()
  let syncing = false
  const releasedMissingBotKeys = new Set<string>()
  const requestedHomeFetchKeys = new Set<string>()

  const reconcile = (): void => {
    if (syncing) {
      return
    }
    syncing = true
    try {
      rekeyActiveSelectionForMigratedLocalWorktrees()
      const state = useAppStore.getState()
      if (!state.workspaceSessionReady) {
        return
      }
      if (botWindow) {
        const botClaims = currentWindowBotClaims()
        // R5: remote/shared bots cannot be verified by main at restore; release only the missing claim once its host read lands.
        let releasingMissing = false
        for (const claim of botClaims) {
          if (claim.hostId === LOCAL_EXECUTION_HOST_ID) {
            continue
          }
          const claimIdentity = `${claim.hostId}|${claim.botId}`
          const hostGroups = readBotGroupsOnHost(claim.hostId)
          if (
            readBotHostState(claim.hostId) === 'live' &&
            readBotHostListed(claim.hostId) &&
            readBotGroupHostListed(claim.hostId) &&
            hostGroups !== undefined &&
            !readHostBots(claim.hostId).some((entry) => entry.id === claim.botId) &&
            !hostGroups.some((entry) => entry.id === claim.botId)
          ) {
            if (!releasedMissingBotKeys.has(claimIdentity)) {
              releasedMissingBotKeys.add(claimIdentity)
              const release =
                botClaims.length === 1
                  ? releaseWindowItem(currentWindowKey())
                  : releaseWindowItem(currentWindowKey(), claim)
              void release.then(
                (ok) => {
                  if (!ok) {
                    releasedMissingBotKeys.delete(claimIdentity)
                  }
                },
                (error: unknown) => {
                  releasedMissingBotKeys.delete(claimIdentity)
                  console.warn('[ownership] Release missing remote bot claim failed:', error)
                }
              )
            }
            if (botClaims.length === 1) {
              releasingMissing = true
            }
          }
        }
        if (releasingMissing) {
          return
        }
      }

      const activeId = state.activeWorktreeId
      const activeOwned =
        activeId !== null &&
        isWorkspaceOwnedByThisWindow(activeId, state.activeWorkspaceExecutionHostId)
      if (activeOwned) {
        return
      }

      if (botWindow) {
        const botClaims = currentWindowBotClaims()
        for (const claim of botClaims) {
          if (!isWorkspaceOwnedByThisWindow(claim.homeWorkspaceKey, claim.hostId)) {
            continue
          }
          const homeKnown = state.getKnownWorktreeById(claim.homeWorkspaceKey, claim.hostId)
          if (homeKnown) {
            activateAndRevealWorkspace(claim.homeWorkspaceKey, {
              executionHostId: claim.hostId,
              revealInSidebar: false,
              // Home Chat is opened by BotHomeChat; never seed a bare terminal in a bot's home.
              providesInitialSurface: true
            })
            openMovedInBotGroupOnce(claim.homeWorkspaceKey, claim.hostId)
            return
          }
          if (claim.hostId !== LOCAL_EXECUTION_HOST_ID && !isBotHostDown(claim.hostId)) {
            const fetchKey = `${claim.hostId}|${claim.homeWorkspaceKey}`
            if (!requestedHomeFetchKeys.has(fetchKey)) {
              requestedHomeFetchKeys.add(fetchKey)
              void state
                .fetchFolderWorkspaces({
                  runtimeEnvironmentId: runtimeTargetEnvironmentId(botHostTarget(claim.hostId))
                })
                .catch(() => {
                  requestedHomeFetchKeys.delete(fetchKey)
                })
            }
          }
        }
      }

      if (workspaceWindow) {
        if (state.activeView !== 'terminal') {
          state.setActiveView('terminal')
        }
        for (const rootClaim of currentWindowWorkspaceClaims()) {
          if (
            isWorkspaceOwnedByThisWindow(rootClaim.workspaceKey, rootClaim.hostId) &&
            state.getKnownWorktreeById(rootClaim.workspaceKey, rootClaim.hostId)
          ) {
            activateAndRevealWorkspace(rootClaim.workspaceKey, {
              executionHostId: rootClaim.hostId,
              revealInSidebar: false,
              fromOwnerRouting: true
            })
            return
          }
        }
      }

      const successor = pickOwnedWorktree(state, activeId)
      if (successor) {
        activateAndRevealWorkspace(successor.id, {
          ...(successor.hostId ? { executionHostId: successor.hostId } : {}),
          revealInSidebar: false
        })
      } else if (activeId !== null) {
        state.setActiveWorktree(null)
      }
    } finally {
      syncing = false
    }
  }

  const unsubSnapshot = subscribeWindowOwnershipSnapshot(reconcile)
  const unsubStore = useAppStore.subscribe((next, prev) => {
    if (
      next.workspaceSessionReady &&
      (!prev.workspaceSessionReady ||
        next.activeWorktreeId !== prev.activeWorktreeId ||
        (workspaceWindow && next.activeView !== prev.activeView) ||
        selectWorktreesByRepo(next) !== selectWorktreesByRepo(prev) ||
        ((botWindow || workspaceWindow) &&
          selectFolderWorkspaces(next) !== selectFolderWorkspaces(prev)))
    ) {
      reconcile()
    }
  })

  if (botWindow) {
    unsubs.push(subscribeToBotChanges(reconcile), subscribeToBotGroupChanges(reconcile))
  }

  reconcile()
  unsubs.push(unsubSnapshot, unsubStore)
}
