import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import {
  currentWindowBotClaim,
  currentWindowKey,
  isBotWindow,
  isProjectWindow,
  isSetWindow,
  isWorkspaceOwnedByThisWindow,
  releaseWindowItem,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { readHostBots, subscribeToBotChanges } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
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
 * Keep a set window (project or bot) pointed at a workspace it owns on boot or when the active workspace moves out / is deleted.
 * For a bot window, defaults to the bot's home (preserving Home Chat) and validates remote/shared bots once their host answers (R5).
 */
export function installSetWindowSelectionSync(unsubs: (() => void)[]): void {
  if (!isSetWindow()) {
    return
  }
  const botWindow = isBotWindow()
  let syncing = false
  let releasedMissingBotKey: string | null = null
  const requestedHomeFetchKeys = new Set<string>()

  const reconcile = (): void => {
    if (syncing) {
      return
    }
    const state = useAppStore.getState()
    if (!state.workspaceSessionReady) {
      return
    }
    syncing = true
    try {
      if (botWindow) {
        const claim = currentWindowBotClaim()
        // R5: remote/shared bots cannot be verified by main at restore; once the host answers without the bot, release.
        if (claim && claim.hostId !== LOCAL_EXECUTION_HOST_ID) {
          const claimIdentity = `${claim.hostId}|${claim.botId}`
          if (
            readBotHostState(claim.hostId) === 'live' &&
            !readHostBots(claim.hostId).some((entry) => entry.id === claim.botId)
          ) {
            if (releasedMissingBotKey !== claimIdentity) {
              releasedMissingBotKey = claimIdentity
              void releaseWindowItem(currentWindowKey()).catch((error: unknown) => {
                console.warn('[ownership] Release missing remote bot window failed:', error)
              })
            }
            return
          }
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
        const claim = currentWindowBotClaim()
        if (claim && isWorkspaceOwnedByThisWindow(claim.homeWorkspaceKey, claim.hostId)) {
          const homeKnown = state.getKnownWorktreeById(claim.homeWorkspaceKey, claim.hostId)
          if (homeKnown) {
            activateAndRevealWorkspace(claim.homeWorkspaceKey, {
              executionHostId: claim.hostId,
              revealInSidebar: false,
              // Home Chat is opened by BotHomeChat; never seed a bare terminal in a bot's home.
              providesInitialSurface: true
            })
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
        selectWorktreesByRepo(next) !== selectWorktreesByRepo(prev) ||
        (botWindow && selectFolderWorkspaces(next) !== selectFolderWorkspaces(prev)))
    ) {
      reconcile()
    }
  })

  if (botWindow) {
    unsubs.push(subscribeToBotChanges(reconcile))
  }

  reconcile()
  unsubs.push(unsubSnapshot, unsubStore)
}

/** @deprecated Alias kept for callers migrating from project-only sync. */
export const installProjectWindowSelectionSync = (unsubs: (() => void)[]): void => {
  if (isProjectWindow()) {
    installSetWindowSelectionSync(unsubs)
  }
}
