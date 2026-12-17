import {
  durableWriteTempPath,
  writeFileDurableIfCurrent
} from '../../../filesystem/durable-file-write'
import type { Bot } from '../../../../shared/bot-types'
import { syncSwitchDirectory } from '../../../bots/bot-switch-directory'
import { join } from 'node:path'
import {
  botHomeFolder,
  botsRootFolder,
  serializeBotHomeWrite,
  localBotHomeFilesystem as fs
} from '../../../bots/bot-home'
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
    readBot && ((id) => reconcileSwitchHome(() => readBot(id)))
  )
}

export function reconcileSwitchHome(
  readBot: () => Bot | undefined,
  root = botsRootFolder()
): Promise<void> {
  return serializeBotHomeWrite(root, async () => {
    const bot = readBot()
    if (!bot) {
      return
    }
    const path = join(botHomeFolder(bot, root), 'bot.json')
    const text = await fs.readText(path)
    if (text === null) {
      if (await fs.fileMissing(path)) {
        return
      }
      throw new Error('bot_home_read_failed')
    }
    const data: unknown = JSON.parse(text)
    if (!data || typeof data !== 'object' || !('id' in data) || data.id !== bot.id) {
      throw new Error('bot_folder_not_owned')
    }
    if ('agent' in data && data.agent === bot.agent) {
      // A previous attempt may have renamed the file but failed the barrier.
      return syncSwitchDirectory(path)
    }
    // Preserve avatar revisions ahead of the store. Never truncate the only
    // readable copy: a failed write must leave a complete file for the retry.
    const next = `${JSON.stringify({ ...data, agent: bot.agent }, null, 2)}\n`
    const published = await writeFileDurableIfCurrent(
      durableWriteTempPath(path),
      path,
      next,
      async () => (await fs.readText(path)) === text
    )
    if (!published) {
      throw new Error('bot_home_changed')
    }
    await syncSwitchDirectory(path)
  })
}
