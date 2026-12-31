// The old bot's chats as a move carries them: Claude's or Droid's transcript, Grok's session folder
// or Codex's rollouts, found
// from Orca's own records of the bot's chats, never from a path a client sends.
import { lstat, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { findBotMoveChatFile } from './bot-move-source-chat-files'
import { botHomeFolder } from '../workspaces/bot-home'
import { isBotBackgroundRun } from '../automations/bot-background-run-records'
import { isBotOwnChat } from '../chats/bot-own-chat'
import type { BotMovePackageEntry } from './bot-move-package'
import { BotMoveRefusal } from './bot-move-refusal'
import { requireStructuredHost } from '../hosts/bot-structured-host'
import { botMoveCodexRolloutPath, readCodexChatRollouts } from './bot-move-codex-chats'
import {
  botMoveGrokSessionPath,
  botMoveTranscriptPath,
  isBotMoveChatAgent,
  isBotMoveFolderChat,
  type BotMoveChat
} from './bot-move-chats'

/** The computer's chats. A move without them would leave the bot's behind, so it stops instead. */
export async function requireBotMoveChatStore(runtime: OrcaRuntimeService) {
  await requireStructuredHost(runtime).catch((error: unknown) => {
    console.warn('[bots] a move couldn’t open the chats:', error)
  })
  const store = readAgentSessionRecordStore()
  if (!store) {
    throw new BotMoveRefusal('Orca can’t open the chats on the bot’s computer.')
  }
  return store
}

/** The bot's own chats on this computer. */
export async function botMoveBotChats(runtime: OrcaRuntimeService, bot: Bot) {
  const store = await requireBotMoveChatStore(runtime)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  return store
    .listRecords()
    .filter(
      (record) =>
        botOfHomeWorkspace([bot], record.location.workspaceId) !== null &&
        isBotOwnChat(record, db, store)
    )
}

/** Every regular file under `folder`, as package paths under `prefix`; links are never followed. */
async function folderEntries(folder: string, prefix: string): Promise<BotMovePackageEntry[]> {
  const entries: BotMovePackageEntry[] = []
  for (const name of (await readdir(folder)).sort()) {
    const path = join(folder, name)
    const info = await lstat(path)
    if (info.isDirectory()) {
      entries.push(...(await folderEntries(path, `${prefix}/${name}`)))
    } else if (info.isFile()) {
      entries.push({ path: `${prefix}/${name}`, sourcePath: path })
    }
  }
  return entries
}

/** The bot's own chats on an agent a move carries, each with its files as the package holds them;
 *  never its Look around and Tidy-up runs, which the new bot's record wouldn't know as runs. */
export async function readBotMoveTranscripts(runtime: OrcaRuntimeService, bot: Bot) {
  const home = botHomeFolder(bot)
  const placeOf = sessionTabPlaceCheck(await requireBotMoveChatStore(runtime))
  const found: (Omit<BotMoveChat, 'home'> & { files: BotMovePackageEntry[] })[] = []
  for (const record of await botMoveBotChats(runtime, bot)) {
    if (isBotBackgroundRun(runtime.parts.bots.lookAround, record)) {
      continue
    }
    const nativeId = record.providerHandleChain.at(-1)?.handle.nativeId
    const agent = record.provider
    // Another agent's chats start fresh on the new computer, and the new bot adopts only chats on
    // its own agent.
    if (!isBotMoveChatAgent(agent) || agent !== bot.agent || !nativeId) {
      continue
    }
    const file = await findBotMoveChatFile(agent, nativeId, home).catch(() => null)
    if (!file) {
      continue
    }
    const { path, ...ids } = file
    const place = placeOf(record.sessionId)
    const chat = {
      sessionId: record.sessionId,
      agent,
      ...ids,
      ...(record.conversationNameSource === 'user' && record.conversationName
        ? { name: record.conversationName }
        : {}),
      ...(place === 'tab' ? {} : { place })
    }
    if (agent === 'codex') {
      const rollouts = await readCodexChatRollouts(path)
      found.push({
        ...chat,
        codexRollouts: rollouts.map((rollout) => rollout.homePath),
        files: rollouts.map((rollout) => ({
          path: botMoveCodexRolloutPath(chat, rollout.homePath),
          sourcePath: rollout.sourcePath
        }))
      })
      continue
    }
    // One transcript, or a session folder (Grok's summary beside its history, Kimi's state).
    const files = !isBotMoveFolderChat(agent)
      ? [{ path: botMoveTranscriptPath(chat), sourcePath: path }]
      : await folderEntries(dirname(path), botMoveGrokSessionPath(chat))
    if (files.length > 0) {
      found.push({ ...chat, files })
    }
  }
  return found
}
