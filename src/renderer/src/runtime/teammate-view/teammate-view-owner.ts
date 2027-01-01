// The one place that enters and leaves a teammate's workspace as this window's active workspace.
// Every way in or out comes through here, by name:
//   in:  'people-row'  a teammate's row in the People panel
//        'row-menu'    View tabs in that row's context menu
//   out: 'pick-self'   your own row in the People panel
//        'back'        the viewing row's Back button
//        'escape'      Esc while a teammate's workspace is active
//        'agent-row'   the agent's row in the left sidebar
//        'list-gone'   the host refused their list (access removed, an older host)
// Restart: none. Viewing is never persisted; `teammateViewReturnTarget` lives in memory only and
// session serialization rewrites active selection back to the owner's workspace.
// The workspace runs on its view environment (teammateViewHostId): the paired paths draw and act on it.
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { selectPairedTeammateView } from '../rpc/subscriptions/paired-teammate-view-holds'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey,
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import type { Bot } from '../../../../shared/bot-types'
import {
  readLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilityObservation
} from '../hosts/capabilities/local-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  teammateViewHostId,
  teammateViewOwner
} from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { ensureRuntimeEnvironmentCompatible } from '../rpc/compatibility/runtime-compatibility-probe'
import { noteTeammateWorkspaceShown } from './teammate-tab-changes'
import {
  BOTS_SHARE_OWNER_VIEW_CAPABILITY,
  BOTS_SHARE_PAIRED_OWNER_VIEWS_CAPABILITY,
  BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import { botTarget } from '@/lib/bot-hosts'
import {
  readCachedRuntimeEnvironmentCapability,
  subscribeRuntimeCompatibilityStatus
} from '../rpc/compatibility/runtime-compatibility-cache'
import { runtimeTargetEnvironmentId } from '../rpc/targets/runtime-client-target'
import {
  agentHomeOwnerHostId,
  readTeamSharingOffered,
  subscribeSharedBotHosts
} from '../hosts/shared-bot-hosts/shared-bot-host-catalog'

type TeammateViewEntry = 'people-row' | 'row-menu'
type TeammateViewExit = 'pick-self' | 'back' | 'escape' | 'agent-row' | 'list-gone'

/** Whether this window can show a teammate's workspace for an agent: the owner's window on the host
 *  that runs it, when that host serves another person's list by name (an older one would answer with
 *  the owner's own list instead), the owner's window on another of his computers paired to that
 *  host once it says it serves those, or a teammate's window on an agent whose host lets one
 *  teammate act in another's workspace. Nothing is offered on an older host, nor while sharing is off for
 *  this account. */
export function canViewTeammates(bot: Pick<Bot, 'hostId' | 'shareViewer'>): boolean {
  if (!readTeamSharingOffered()) {
    return false
  }
  if (bot.shareViewer !== undefined) {
    return sharedHostServesTeammateViews(bot)
  }
  if (bot.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return pairedHostOfOwnersAgent(bot) !== null
  }
  return (
    bot.hostId === LOCAL_EXECUTION_HOST_ID &&
    (readLocalRuntimeCapabilitiesOrUnknown()?.includes(
      SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY
    ) ??
      // Not probed yet: this window's own host is its own build, so it serves them.
      true)
  )
}

/** A shared agent's host, once its status said it lets a teammate view another's workspace (or,
 *  with `capability`, the owner's). */
function sharedHostServesTeammateViews(
  bot: Pick<Bot, 'hostId'>,
  capability: string = BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY
): boolean {
  const environmentId = runtimeTargetEnvironmentId(botTarget(bot))
  return (
    environmentId !== null &&
    readCachedRuntimeEnvironmentCapability(environmentId, capability) === true
  )
}

/** The paired server running one of the owner's own agents, once it said it serves his paired
 *  devices' views of his teammates; null for any other agent. */
function pairedHostOfOwnersAgent(bot: Pick<Bot, 'hostId' | 'shareViewer'>): string | null {
  return bot.shareViewer === undefined &&
    bot.hostId !== LOCAL_EXECUTION_HOST_ID &&
    sharedHostServesTeammateViews(bot, BOTS_SHARE_PAIRED_OWNER_VIEWS_CAPABILITY)
    ? runtimeTargetEnvironmentId(botTarget(bot))
    : null
}

/** Whether a teammate's window can open the owner's own workspace: its host says it serves that. */
function canViewOwner(bot: Pick<Bot, 'hostId' | 'shareViewer'>): boolean {
  return (
    bot.shareViewer !== undefined &&
    sharedHostServesTeammateViews(bot, BOTS_SHARE_OWNER_VIEW_CAPABILITY)
  )
}

/** `canViewOwner`, re-read as the agent's host's capabilities become known. */
export function useCanViewOwner(bot: Pick<Bot, 'hostId' | 'shareViewer'>): boolean {
  return useSyncExternalStore(subscribeTeammateViewCapabilities, () => canViewOwner(bot))
}

/** Opening a view waits for the host to have said it serves another person's list. */
function hostServesTeammateLists(bot: Pick<Bot, 'hostId' | 'shareViewer'>): boolean {
  return (
    bot.shareViewer !== undefined ||
    bot.hostId !== LOCAL_EXECUTION_HOST_ID ||
    readLocalRuntimeCapabilities().includes(SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY)
  )
}

function subscribeTeammateViewCapabilities(listener: () => void): () => void {
  const local = subscribeLocalRuntimeCapabilityObservation(listener)
  const remote = subscribeRuntimeCompatibilityStatus(() => listener())
  const sharing = subscribeSharedBotHosts(listener)
  return () => {
    local()
    remote()
    sharing()
  }
}

/** `canViewTeammates`, re-read when this host's, or the agent's host's, capabilities become known. */
export function useCanViewTeammates(bot: Pick<Bot, 'hostId' | 'shareViewer'> | null): boolean {
  return useSyncExternalStore(subscribeTeammateViewCapabilities, () =>
    bot ? canViewTeammates(bot) : false
  )
}

/** Whether the bot's host opens anybody else's workspace to this person; a team's Member sees only
 *  their own chats. */
export function seesOthersWorkspaces(bot: Pick<Bot, 'shareViewer'>): boolean {
  return bot.shareViewer?.role !== 'member'
}

let viewMoves = 0

/** Grows each time the person enters or leaves a teammate's workspace here. Neither records a
 *  workspace visit, so work waiting on the person's navigation compares this too. */
export function teammateViewRevision(): number {
  return viewMoves
}

/** Makes `accountId`'s workspace the active workspace, remembering the owner's workspace to return to. */
export function viewTeammateWorkspace(
  bot: Pick<Bot, 'id' | 'hostId' | 'folderWorkspaceId' | 'shareViewer'>,
  accountId: string,
  _entry: TeammateViewEntry
): void {
  if (
    !canViewTeammates(bot) ||
    !seesOthersWorkspaces(bot) ||
    !hostServesTeammateLists(bot) ||
    (accountId === OWNER_VIEW_ACCOUNT && !canViewOwner(bot))
  ) {
    return
  }
  const view = personWorkspaceKey({
    folderWorkspaceId: bot.folderWorkspaceId,
    botId: bot.id,
    accountId
  })
  const state = useAppStore.getState()
  if (state.activeWorktreeId === view) {
    return
  }
  // Switching teammate A -> teammate B preserves the owner's original workspace as the return target.
  const returnTarget =
    state.activeWorktreeId && !isPersonWorkspaceKey(state.activeWorktreeId)
      ? {
          worktreeId: state.activeWorktreeId,
          workspaceKey: state.activeWorkspaceKey,
          executionHostId: state.activeWorkspaceExecutionHostId,
          activeRepoId: state.activeRepoId
        }
      : state.teammateViewReturnTarget
  state.setTeammateViewReturnTarget(returnTarget)
  // The owner's agent on another computer of his: main reaches the view there, named before any call.
  const pairedHost = pairedHostOfOwnersAgent(bot)
  const bound = pairedHost
    ? window.api.runtimeEnvironments.bindTeammateView({ view, environmentId: pairedHost })
    : Promise.resolve()
  // The status probe a paired call makes first, made now so the view's facts are known when drawn.
  void bound
    .then(() => ensureRuntimeEnvironmentCompatible(teammateViewOwner(view)))
    .catch(() => null)
  viewMoves += 1
  const release = pairedHost && selectPairedTeammateView(view)
  state.setActiveWorktree(view, teammateViewHostId(view), { skipActivationSpawn: true })
  if (release) {
    const leave = (): void => {
      if (useAppStore.getState().activeWorktreeId !== view) {
        stop()
        release()
      }
    }
    const stop = subscribeAppStoreKeys(['activeWorktreeId'], leave)
    leave()
  }
  noteTeammateWorkspaceShown(view)
}

/** Restores the owner's previous workspace (or the viewed teammate's Home fallback). */
export function endTeammateView(
  homeOrView: string,
  exit: TeammateViewExit,
  onLeft?: () => void
): void {
  const state = useAppStore.getState()
  const active = state.activeWorktreeId
  if (!active || !isPersonWorkspaceKey(active)) {
    return
  }
  const activeHome = homeOfPersonWorkspace(active)
  if (active !== homeOrView && activeHome !== homeOrView) {
    return
  }
  const target = state.teammateViewReturnTarget
  const useHome = (exit === 'agent-row' || exit === 'pick-self') && activeHome !== null
  const worktreeId = useHome ? activeHome : (target?.worktreeId ?? activeHome)
  // A Home runs on its own agent's host: Back and Forward select it without one, and a view can lack a return target.
  const executionHostId =
    worktreeId === activeHome && (target?.worktreeId !== activeHome || !target?.executionHostId)
      ? activeHome
        ? agentHomeOwnerHostId(activeHome, { rows: selectFolderWorkspaces(state) })
        : LOCAL_EXECUTION_HOST_ID
      : (target?.executionHostId ?? LOCAL_EXECUTION_HOST_ID)
  const matchedTarget = target && target.worktreeId === worktreeId ? target : null
  state.setTeammateViewReturnTarget(null)
  if (!worktreeId) {
    return
  }
  const goBack = () =>
    state.setActiveWorktree(worktreeId, executionHostId, {
      skipActivationSpawn: true,
      ...(matchedTarget
        ? {
            stateTransition: () => ({
              activate: true,
              patch: { activeRepoId: matchedTarget.activeRepoId }
            })
          }
        : {})
    })
  // A list that went away takes the person back without their asking.
  if (exit === 'list-gone') {
    runAsAutomaticWorkspaceOpen(goBack)
  } else {
    viewMoves += 1
    goBack()
  }
  onLeft?.()
}
