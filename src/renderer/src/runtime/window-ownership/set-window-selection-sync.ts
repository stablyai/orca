import { canActivateWorktree } from '@/lib/workspace/activation/workspace-navigation-target'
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
import {
  readHostBots,
  subscribeToBotChanges,
  readBotHostListed,
  readBotHostState
} from '@/lib/bot-catalog-snapshot'
import { isBotHostDown } from '@/lib/bot-host-views'
import { botHostTarget } from '@/lib/bot-hosts'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { createOwnershipActivation, pickOwnedWorktree } from './owned-worktree-successor'
import { rekeyActiveSelectionForMigratedLocalWorktrees } from './rekey-migrated-local-selection'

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
  const ownsSelection = (state: AppState): boolean =>
    state.activeWorktreeId !== null &&
    isWorkspaceOwnedByThisWindow(state.activeWorktreeId, state.activeWorkspaceExecutionHostId)
  let hasDestination = false
  const { activate: requestActivation, deferToNotifiedNavigation } = createOwnershipActivation(
    unsubs,
    () => reconcile(),
    () => {
      const state = useAppStore.getState()
      return hasDestination && state.workspaceSessionReady && !ownsSelection(state)
    }
  )
  const activate = (...args: Parameters<typeof requestActivation>): void => {
    hasDestination = true
    requestActivation(...args)
  }
  let syncing = false
  const releasedMissingBotKeys = new Set<string>()
  const requestedHomeFetchKeys = new Set<string>()

  const reconcile = (): void => {
    if (syncing) {
      return
    }
    syncing = true
    hasDestination = false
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
          if (
            readBotHostState(claim.hostId) === 'live' &&
            readBotHostListed(claim.hostId) &&
            !readHostBots(claim.hostId).some((entry) => entry.id === claim.botId)
          ) {
            if (!releasedMissingBotKeys.has(claimIdentity)) {
              releasedMissingBotKeys.add(claimIdentity)
              const release =
                botClaims.length === 1
                  ? releaseWindowItem(currentWindowKey())
                  : releaseWindowItem(currentWindowKey(), claim)
              void release.catch((error: unknown) => {
                console.warn('[ownership] Release missing remote bot claim failed:', error)
              })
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
      if (ownsSelection(state) || deferToNotifiedNavigation()) {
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
            if (!canActivateWorktree(state, homeKnown)) {
              continue
            }
            activate(claim.homeWorkspaceKey, claim.hostId, {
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

      if (workspaceWindow) {
        if (state.activeView !== 'terminal') {
          state.setActiveView('terminal')
        }
        for (const rootClaim of currentWindowWorkspaceClaims()) {
          if (!isWorkspaceOwnedByThisWindow(rootClaim.workspaceKey, rootClaim.hostId)) {
            continue
          }
          const row = state.getKnownWorktreeById(rootClaim.workspaceKey, rootClaim.hostId)
          if (row && canActivateWorktree(state, row)) {
            activate(rootClaim.workspaceKey, rootClaim.hostId, {
              fromOwnerRouting: true
            })
            return
          }
        }
      }

      const successor = pickOwnedWorktree(state, activeId)
      if (successor) {
        activate(successor.id, successor.hostId)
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
        next.deleteStateByWorktreeId !== prev.deleteStateByWorktreeId ||
        selectWorktreesByRepo(next) !== selectWorktreesByRepo(prev) ||
        ((botWindow || workspaceWindow) &&
          selectFolderWorkspaces(next) !== selectFolderWorkspaces(prev)))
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
