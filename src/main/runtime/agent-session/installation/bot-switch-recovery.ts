import type { Bot } from '../../../../shared/bot-types'
import { join } from 'node:path'
import { botHomeFolder, localBotHomeFilesystem as fs } from '../../../bots/bot-home'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { openBotSwitchJournal } from '../../../bots/bot-switch-journal'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'

export function recoverBotSwitch(
  store: AgentSessionRecordStore,
  directory: string,
  readBot?: (id: string) => Bot | undefined,
  isBotHome?: (workspaceId: string) => boolean
): Promise<void> {
  return openBotSwitchJournal(
    store,
    directory,
    (id) => readBot?.(id)?.providerSwitchCommit,
    (id) => {
      // Startup can finish while a journal retry is still pending. Resolve at publication
      // time so a retry can refresh saved and live chats, but never another profile's host.
      const host = getStructuredAgentSessionHost()
      if (host?.deps.store === store) {
        return host.publishBotSwitchStatus(id)
      }
    },
    (id) => {
      if (isBotGroupMemberSession(id)) {
        return true
      }
      const record = store.getRecord(id)
      if (!record) {
        return false
      }
      return isBotHome?.(record.location.workspaceId) ?? record.location.workspaceKind === 'folder'
    },
    async (id) => {
      const bot = readBot?.(id)
      if (bot) {
        await reconcileSwitchHome(bot)
      }
    }
  )
}

// A crash may have advanced bot.json before the Bot Store commit. Preserve all
// other fields, especially avatar revisions that can be ahead of the store.
export async function reconcileSwitchHome(bot: Bot, root?: string): Promise<void> {
  const path = join(botHomeFolder(bot, root), 'bot.json')
  const text = await fs.readText(path)
  if (text === null && (await fs.fileMissing(path))) {
    return
  }
  const data: unknown = text === null ? null : JSON.parse(text)
  if (!data || typeof data !== 'object' || !('id' in data) || data.id !== bot.id) {
    throw new Error('bot_folder_not_owned')
  }
  if ('agent' in data && data.agent === bot.agent) {
    return
  }
  const next = `${JSON.stringify({ ...data, agent: bot.agent }, null, 2)}\n`
  if (text === null || !(await fs.replaceText(path, text, next))) {
    throw new Error('bot_home_repair_failed')
  }
}
