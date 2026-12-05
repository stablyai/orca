import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { ItemGoneEvent } from '../../../shared/window-ownership/window-claim-mutations'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../shared/worktree/types'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { onTeamFeatureBlockChanged } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import type { RuntimeStore } from '../construction/runtime-store-contract'

export function collectLocalBotIdsByHome(
  store: RuntimeStore | null
): Map<WorkspaceIdentity, string> {
  const existingBotIdsByHome = new Map<WorkspaceIdentity, string>()
  for (const bot of store?.getBots?.() ?? []) {
    const homeIdentity = workspaceIdentityOf(
      LOCAL_EXECUTION_HOST_ID,
      folderWorkspaceKey(bot.folderWorkspaceId)
    )
    existingBotIdsByHome.set(homeIdentity, bot.id)
  }
  return existingBotIdsByHome
}

export function hasCatalogBot(
  store: RuntimeStore | null,
  botsEnabled: boolean,
  hostId: ExecutionHostId,
  homeWorkspaceKey: string,
  botId: string
): boolean {
  if (!botsEnabled) {
    return false
  }
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return (
      store
        ?.getBots?.()
        .some(
          (bot) =>
            bot.id === botId && folderWorkspaceKey(bot.folderWorkspaceId) === homeWorkspaceKey
        ) ?? false
    )
  }
  // Paired servers and shared bots live on runtime hosts whose catalog main does not own (§3.1 B3).
  return (
    parseExecutionHostId(hostId)?.kind === 'runtime' &&
    parseWorkspaceKey(homeWorkspaceKey)?.type === 'folder'
  )
}

export function isCatalogBotHome(
  store: RuntimeStore | null,
  botsEnabled: boolean,
  hostId: ExecutionHostId,
  workspaceKey: string
): boolean {
  if (!botsEnabled || hostId !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  return (
    store?.getBots?.().some((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === workspaceKey) ??
    false
  )
}

export function watchBotsDisabledForOwnership(params: {
  readonly onClientEvent: (
    listener: (event: RuntimeClientEvent) => void,
    options?: { consumesTerminalSideEffects?: boolean }
  ) => () => void
  readonly isBotsEnabled: () => boolean
  readonly onBotsDisabled: () => void
}): () => void {
  const unsubSettings = params.onClientEvent(
    (event) => {
      if (
        event.type === 'settingsChanged' &&
        event.keys.includes('botsEnabled') &&
        !params.isBotsEnabled()
      ) {
        params.onBotsDisabled()
      }
    },
    { consumesTerminalSideEffects: false }
  )
  const unsubTeamPolicy = onTeamFeatureBlockChanged(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.bots,
    (blocked) => {
      if (blocked) {
        params.onBotsDisabled()
      }
    }
  )
  return () => {
    unsubSettings()
    unsubTeamPolicy()
  }
}

export function prunePendingWorktreesForItemGone(
  pending: Map<WorkspaceIdentity, Worktree>,
  event: ItemGoneEvent
): void {
  if (event.kind === 'workspace') {
    pending.delete(workspaceIdentityOf(event.hostId, event.workspaceKey))
  } else if (event.kind === 'bot') {
    pending.delete(workspaceIdentityOf(event.hostId, event.homeWorkspaceKey))
  } else {
    for (const [identity, wt] of pending) {
      if (wt.hostId === event.hostId && wt.repoId === event.repoId) {
        pending.delete(identity)
      }
    }
  }
}
