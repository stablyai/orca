import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { pendingBotWorkResume } from '../runtime/construction/bot-work-allowed'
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
      const { anchorSessionId, ...group } = legacy
      const home = await groups.runtime.bots.createGroupHome(legacy.name, agent)
      // A veto must finish this reserved home before another pass can claim the same room.
      let resume = pendingBotWorkResume(groups.runtime)
      while (resume) {
        await resume
        resume = pendingBotWorkResume(groups.runtime)
      }
      if (!isCurrent()) {
        return
      }
      groups.store.put({
        ...group,
        ...home,
        revision: legacy.revision + 1
      })
      groups.trackHomeFolderId?.(home.folderWorkspaceId)
      await closeStructuredAgentSessionChild(anchorSessionId, { runtime: groups.runtime })
    })
  }
  if (isCurrent()) {
    groups.changed()
  }
}
