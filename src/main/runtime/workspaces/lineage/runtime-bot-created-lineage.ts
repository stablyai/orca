import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceBotOwner } from '../../../../shared/worktree/types'
import type {
  ResolvedWorkspaceParent,
  WorktreeLineageInput,
  WorktreeLineageResolution
} from './runtime-worktree-lineage-resolution'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { botOwnerOf } from '../../../bots/workspaces/bot-workspace-place'
import { workerCreatedLineage } from './runtime-worker-created-lineage'

export type BotCaller = {
  home?: ResolvedWorkspaceParent
  replaces?: WorkspaceKey
  botOwner?: WorkspaceBotOwner
}

export type BotActorLookupDeps = {
  getStore(): RuntimeStore | null
  readStoreInstallationId(): Promise<string | undefined>
  groupHomeMemberBot?: (
    workspaceKey: string,
    sessionId?: string
  ) => { botId: string; folderWorkspaceId: string } | undefined
  resolveOriginChatSessionId?: (sessionId: string) => string | undefined
}

const BOT_CONTEXT = { source: 'orchestration-context', confidence: 'explicit' } as const

/** A create from a bot's home (or a group home, redirected to its acting member) nests under that
 *  bot's home unless the caller explicitly asked for no parent; top-level creates carry ownership on `botOwner`. */
export function botCreatedLineage(
  resolution: WorktreeLineageResolution,
  botCaller: BotCaller | null,
  input: WorktreeLineageInput
): WorktreeLineageResolution {
  if (!botCaller?.home || resolution.kind === 'crossStore' || input.noParent === true) {
    return resolution
  }
  const botHome = botCaller.home
  if (resolution.kind === 'lineage' && resolution.parent.workspaceKey === botCaller.replaces) {
    return { ...resolution, parent: botHome }
  }
  if (
    resolution.kind === 'lineage' &&
    (resolution.origin === 'orchestration' ||
      (resolution.capture.confidence === 'explicit' &&
        resolution.parent.workspaceKey !== botHome.workspaceKey))
  ) {
    return resolution
  }
  const placement = workerCreatedLineage(input, {
    kind: 'lineage',
    parent: botHome,
    origin: 'orchestration',
    capture: BOT_CONTEXT
  })
  // Keep the persisted task capture, but remember which parent was picked by the host.
  return input.parentWorkspace || input.parentWorktree
    ? placement
    : { ...placement, inferredBotHome: true }
}

/** Actor -> botOwner: bot home -> that bot; group home -> acting member; else `botOwnerOf` (stamp or legacy chain). */
export async function resolveBotOwnerForActorWorkspace(
  callerWorkspaceId: string,
  callerAgentSessionId: string | undefined,
  deps: BotActorLookupDeps
): Promise<{
  botOwner?: WorkspaceBotOwner
  homeFolderKey?: WorkspaceKey
  replaces?: WorkspaceKey
} | null> {
  const store = deps.getStore()
  const scope = parseWorkspaceKey(callerWorkspaceId)
  const folderKey =
    scope?.type === 'folder' ? folderWorkspaceKey(scope.folderWorkspaceId) : undefined
  if (folderKey) {
    const directBot = (store?.getBots() ?? []).find(
      (bot) => folderWorkspaceKey(bot.folderWorkspaceId) === folderKey
    )
    const member = directBot
      ? undefined
      : deps.groupHomeMemberBot?.(folderKey, callerAgentSessionId)
    const botId = directBot?.id ?? member?.botId
    if (botId) {
      const installationId = await deps.readStoreInstallationId().catch(() => undefined)
      const trimmedSessionId = directBot ? callerAgentSessionId?.trim() : undefined
      const originChatSessionId = trimmedSessionId
        ? deps.resolveOriginChatSessionId
          ? deps.resolveOriginChatSessionId(trimmedSessionId)
          : trimmedSessionId
        : undefined
      return {
        homeFolderKey: member ? folderWorkspaceKey(member.folderWorkspaceId) : folderKey,
        ...(member ? { replaces: folderKey } : {}),
        ...(installationId
          ? {
              botOwner: {
                installationId,
                botId,
                how: 'created',
                ...(originChatSessionId ? { originChatSessionId } : {})
              }
            }
          : {})
      }
    }
  }
  const ownInstallationId = await deps.readStoreInstallationId().catch(() => undefined)
  const owner = botOwnerOf(store, { workspaceId: callerWorkspaceId }, { ownInstallationId })
  if (owner?.kind !== 'bot') {
    return null
  }
  const installationId = owner.installationId ?? ownInstallationId
  return installationId
    ? {
        botOwner: {
          installationId,
          botId: owner.botId,
          how: 'created',
          ...(owner.placement === 'top-level' ? { placement: 'top-level' } : {}),
          ...(owner.originChatSessionId ? { originChatSessionId: owner.originChatSessionId } : {})
        }
      }
    : null
}

/** Where the creating session or terminal runs among bots, and the `botOwner` to stamp. */
export async function resolveBotCaller(
  input: WorktreeLineageInput | undefined,
  lineage: {
    deps: BotActorLookupDeps & { getSessionWorkspaceKey(sessionId: string): Promise<string> }
    resolveParent: (selector: string) => Promise<ResolvedWorkspaceParent>
    showCallerTerminal: (handle: string) => Promise<{ worktreeId: string }>
  }
): Promise<BotCaller | null> {
  if (!input) {
    return null
  }
  const callerWorkspaceKey =
    (input.callerAgentSessionId &&
      (await lineage.deps
        .getSessionWorkspaceKey(input.callerAgentSessionId)
        .catch(() => undefined))) ||
    (input.callerTerminalHandle &&
      (await lineage.showCallerTerminal(input.callerTerminalHandle).then(
        (terminal) => terminal.worktreeId,
        () => undefined
      )))
  if (!callerWorkspaceKey) {
    return null
  }
  const actor = await resolveBotOwnerForActorWorkspace(
    callerWorkspaceKey,
    input.callerAgentSessionId,
    lineage.deps
  )
  if (!actor) {
    return null
  }
  const home = actor.homeFolderKey
    ? await lineage.resolveParent(actor.homeFolderKey).catch(() => null)
    : null
  return home || actor.botOwner
    ? {
        ...(home ? { home } : {}),
        ...(actor.replaces ? { replaces: actor.replaces } : {}),
        ...(actor.botOwner ? { botOwner: actor.botOwner } : {})
      }
    : null
}
