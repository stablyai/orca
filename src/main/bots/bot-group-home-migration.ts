import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { pendingBotWorkResume } from '../runtime/construction/bot-work-allowed'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'
import { removeBotGroupHome } from './bot-home-workspace'
import { BotGroupStore } from './bot-group-store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotGroupRuntime } from './bot-group-runtime'
import { requireStructuredHost } from './bot-chat-session'

/** Gives each group saved before groups had homes its own home, and closes the spare bot session
 *  its room hung on. Runs once a runtime opens its database; a failure is retried next start. */
export async function migrateBotGroupHomes(
  groups: BotGroupRuntime,
  isCurrent: () => boolean
): Promise<void> {
  for (const existing of groups.store.list()) {
    groups.trackHomeFolderId?.(existing.folderWorkspaceId)
  }
  const legacyGroups = groups.store.legacy()
  if (legacyGroups.length === 0) {
    return
  }
  // Startup runs before the native-chat host is installed; closing without it closes nothing.
  await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
  for (const { id, revision } of legacyGroups) {
    if (!isCurrent()) {
      return
    }
    await runKeyedSerializedOperation(groups.queues, id, async () => {
      if (!isCurrent()) {
        return
      }
      const legacy = groups.store.legacy().find((room) => room.id === id)
      if (!legacy || legacy.revision !== revision) {
        return
      }
      const agent =
        groups.runtime.bots.list().find((bot) => bot.id === legacy.members[0]?.botId)?.agent ??
        'claude'
      const { anchorSessionId, reservedHome, ...group } = legacy
      const home = reservedHome ?? (await groups.runtime.bots.createGroupHome(legacy.name, agent))
      try {
        if (!isCurrent() || pendingBotWorkResume(groups.runtime) || isHostShuttingDown()) {
          // Keep the anchor until a veto or the next process can finish the migration.
          if (!reservedHome) {
            groups.db.putBotGroup({ ...legacy, reservedHome: home })
          }
          return
        }
        groups.store.put({ ...group, ...home, revision: revision + 1 })
      } catch (error) {
        if (!reservedHome) {
          await removeBotGroupHome(groups.runtime, home)
        }
        throw error
      }
      groups.trackHomeFolderId?.(home.folderWorkspaceId)
      await closeStructuredAgentSessionChild(anchorSessionId, { runtime: groups.runtime })
    })
  }
  if (isCurrent()) {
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
  return new BotGroupStore(orchestration)
    .list()
    .some((group) => group.folderWorkspaceId === folderWorkspaceId)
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
