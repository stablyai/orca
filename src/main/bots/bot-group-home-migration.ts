import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { pendingBotWorkResume } from '../runtime/construction/bot-work-allowed'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'
import { releaseVerifiedGroupMail } from './bot-group-held-mail'
import { removeBotGroupHome } from './bot-home-workspace'
import { BotGroupStore } from './bot-group-store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotGroupRuntime } from './bot-group-runtime'
import { requireStructuredHost } from './bot-chat-session'

/** Gives each group saved before groups had homes its own home, and closes the spare bot session
 *  its room hung on. */
export async function migrateBotGroupHomes(
  groups: BotGroupRuntime,
  isCurrent: () => boolean,
  onFailure: (error: unknown) => void = console.warn
): Promise<void> {
  for (const existing of groups.store.list()) {
    groups.trackHomeFolderId?.(existing.folderWorkspaceId)
    groups.pendingHomes.delete(existing.id)
    if (isCurrent()) {
      releaseVerifiedGroupMail(groups, existing, onFailure)
    }
  }
  const legacyGroups = groups.store.legacy()
  if (legacyGroups.length === 0) {
    return
  }
  for (const { id, reservedHome } of legacyGroups) {
    groups.pendingHomes.add(id)
    if (reservedHome) {
      groups.trackHomeFolderId(reservedHome.folderWorkspaceId)
    }
  }
  // Startup runs before the native-chat host is installed; closing without it closes nothing.
  await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
  let promoted = false
  for (const { id, revision } of legacyGroups) {
    if (!isCurrent()) {
      return
    }
    await runKeyedSerializedOperation(groups.queues, id, async () => {
      if (!isCurrent()) {
        return
      }
      const legacy = groups.store.legacy().find((room) => room.id === id)
      if (!legacy) {
        return
      }
      if (legacy.revision !== revision) {
        throw new Error('The group changed while its home was being restored.')
      }
      const agent =
        groups.runtime.bots.list().find((bot) => bot.id === legacy.members[0]?.botId)?.agent ??
        'claude'
      const { anchorSessionId, reservedHome, ...group } = legacy
      let reserved = reservedHome
      if (reservedHome) {
        const folders = groups.runtime.requireStore().getFolderWorkspaces?.()
        if (!folders) {
          throw new Error('Could not verify the reserved group home.')
        }
        if (!folders.some((folder) => folder.id === reservedHome.folderWorkspaceId)) {
          groups.untrackHomeFolderId(reservedHome.folderWorkspaceId)
          reserved = undefined
        }
      }
      const home = reserved ?? (await groups.runtime.bots.createGroupHome(legacy.name, agent))
      try {
        if (!isCurrent() || pendingBotWorkResume(groups.runtime) || isHostShuttingDown()) {
          // Keep the anchor until a veto or the next process can finish the migration.
          if (!reserved) {
            groups.db.putBotGroup({ ...legacy, reservedHome: home })
            groups.trackHomeFolderId(home.folderWorkspaceId)
          }
          return
        }
        groups.store.put({ ...group, ...home, revision: revision + 1 })
      } catch (error) {
        if (!reserved) {
          await removeBotGroupHome(groups.runtime, home)
        }
        throw error
      }
      promoted = true
      groups.pendingHomes.delete(id)
      groups.trackHomeFolderId?.(home.folderWorkspaceId)
      releaseVerifiedGroupMail(groups, group, onFailure)
      await closeStructuredAgentSessionChild(anchorSessionId, { runtime: groups.runtime })
    }).catch(onFailure)
  }
  if (isCurrent() && promoted) {
    groups.changed()
  }
}

export function isBotGroupHomeFolderWorkspace(
  runtime: Partial<Pick<OrcaRuntimeService, 'getExistingOrchestrationDb'>>,
  folderWorkspaceId: string
): boolean {
  const orchestration = runtime.getExistingOrchestrationDb?.()
  if (!orchestration) {
    return false
  }
  const store = new BotGroupStore(orchestration)
  return (
    store.list({ strict: true }).some((group) => group.folderWorkspaceId === folderWorkspaceId) ||
    store.legacy().some((group) => group.reservedHome?.folderWorkspaceId === folderWorkspaceId)
  )
}

export function assertNotBotGroupHomeFolderWorkspace(
  runtime: Partial<Pick<OrcaRuntimeService, 'getExistingOrchestrationDb'>>,
  folderWorkspaceId: string
): void {
  if (isBotGroupHomeFolderWorkspace(runtime, folderWorkspaceId)) {
    throw new Error(
      'Cannot delete a bot group home folder workspace directly. Delete the bot group instead.'
    )
  }
}
