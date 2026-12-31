// Packs a stopped bot: its home, chats, rows, schedules and waiting mail, sealed in the move's outbox,
// with a fingerprint of what went in so the commit can tell whether anything changed since.
import { createHash } from 'node:crypto'
import { rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import type { BotMoveLeftover } from '#shared/bots/moving/bot-move'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { structuredSessionIdleEdgeMailboxes } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-target'
import { botHomeFolder } from '../workspaces/bot-home'
import { botMoveChatJournalEntries } from './bot-move-chat-journal-runtime'
import type { BotMoveChats } from './bot-move-chats'
import { botMoveFolder } from './bot-move-folders'
import { readBotMoveHome } from './bot-move-home'
import { writeBotMovePackage, type BotMovePackageEntry } from './bot-move-package'
import { BotMoveHeldMailSchema, type BotMoveHeldMail } from './bot-move-package-records'
import { readBotMoveRecord, writeBotMoveRecord } from './bot-move-record-file'
import { BotMoveRefusal } from './bot-move-refusal'
import { botMoveRowSchemas } from './bot-move-row-schemas'
import { botMoveBotChats, readBotMoveTranscripts } from './bot-move-source-chats'
import { botMoveUnsentMessages } from './bot-move-unsent'
import { botMoveLeftovers } from './bot-move-source-facts'
import { botMoveRegistrationEntries } from './bot-move-source-registrations'

const HELD_MAIL = 'held-mail.json'
const json = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8')

export type PackedBotMove = {
  path: string
  sha256: string
  key: string
  bytes: number
  fingerprint: string
  leftovers: BotMoveLeftover[]
}

/** Everything a package is made from, by content for what Orca stores and by size and time for files. */
export async function botMoveFingerprint(
  runtime: OrcaRuntimeService,
  bot: Bot,
  targetPlatform: string
): Promise<string> {
  const hash = createHash('sha256')
  const home = await readBotMoveHome(botHomeFolder(bot))
  const chats = await readBotMoveTranscripts(runtime, bot)
  for (const entry of [...home.entries, ...chats.flatMap((chat) => chat.files)]) {
    const info = entry.sourcePath ? await stat(entry.sourcePath) : null
    hash.update(`${entry.path}\0${info?.size}\0${info?.mtimeMs}\n`)
  }
  hash.update(json(await runtime.parts.bots.botItems.store().exportMoveRows(bot.id)))
  hash.update(json(await runtime.parts.bots.botWork.moveStore().exportMoveRows(bot.id)))
  hash.update(json(await botMoveUnsentMessages(runtime, bot)))
  for (const entry of botMoveRegistrationEntries(runtime, bot, targetPlatform)) {
    hash.update(entry.bytes)
  }
  return hash.digest('hex')
}

async function readHeldMail(moveId: string): Promise<BotMoveHeldMail> {
  return (await readBotMoveRecord(moveId, HELD_MAIL, BotMoveHeldMailSchema)) ?? []
}

/** Takes the mail waiting in the bot's chats into the move; written before any is marked. */
async function holdMail(runtime: OrcaRuntimeService, bot: Bot, moveId: string): Promise<void> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const held = await readHeldMail(moveId)
  const known = new Set(held.map((message) => message.id))
  const taken: BotMoveHeldMail = []
  for (const record of await botMoveBotChats(runtime, bot)) {
    for (const handle of structuredSessionIdleEdgeMailboxes(record.sessionId, () => db)) {
      for (const message of db.inbox.getUndeliveredUnreadMessages(handle)) {
        taken.push({
          handle,
          id: message.id,
          from: message.from_handle,
          subject: message.subject,
          body: message.body,
          type: message.type,
          at: message.created_at
        })
      }
    }
  }
  if (taken.length === 0) {
    return
  }
  await writeBotMoveRecord(moveId, HELD_MAIL, [
    ...held,
    ...taken.filter((message) => !known.has(message.id))
  ])
  for (const handle of new Set(taken.map((message) => message.handle))) {
    db.inbox.markAsDelivered(
      taken.filter((message) => message.handle === handle).map((message) => message.id),
      handle
    )
  }
}

/** Gives held mail back to the bot's chats, for a move that was canceled. */
export async function releaseBotMoveMail(
  runtime: OrcaRuntimeService,
  moveId: string
): Promise<void> {
  const held = await readHeldMail(moveId)
  if (held.length > 0) {
    runtime.parts.orchestration
      .getOrchestrationDb()
      .inbox.markAsUndelivered(held.map((message) => message.id))
  }
  await rm(join(botMoveFolder(moveId), HELD_MAIL), { force: true })
}

export function forgetBotMoveOutbox(moveId: string): Promise<void> {
  return rm(join(botMoveFolder(moveId), 'outbox'), { recursive: true, force: true })
}

export async function packBotMove(
  runtime: OrcaRuntimeService,
  bot: Bot,
  moveId: string,
  targetPlatform: string
): Promise<PackedBotMove> {
  const snapshot = join(botMoveFolder(moveId), 'snapshot')
  await rm(snapshot, { recursive: true, force: true })
  await forgetBotMoveOutbox(moveId)
  await holdMail(runtime, bot, moveId)
  // First, so a change while packing shows at the commit.
  const fingerprint = await botMoveFingerprint(runtime, bot, targetPlatform)
  try {
    const homeFolder = botHomeFolder(bot)
    const home = await readBotMoveHome(homeFolder, snapshot)
    if (home.secrets.length > 0) {
      throw new BotMoveRefusal(
        `These lines look like they hold a secret, which a move never carries: ${home.secrets.join(', ')}.`
      )
    }
    const transcripts = await readBotMoveTranscripts(runtime, bot)
    const chats: BotMoveChats = {
      oldHome: homeFolder,
      chats: transcripts.map(({ files: _files, ...chat }) => ({
        ...chat,
        home: chat.sessionId === bot.chatSessionId
      }))
    }
    const leftovers = await botMoveLeftovers(runtime, bot, {
      home,
      carriedChats: new Set(transcripts.map((chat) => chat.sessionId)),
      targetPlatform
    })
    const { botItems, botWork } = runtime.parts.bots
    const entries: BotMovePackageEntry[] = [
      {
        path: 'record/move.json',
        bytes: json({
          botId: bot.id,
          avatarUpload: bot.avatar?.startsWith('upload') === true,
          leftovers
        })
      },
      { path: 'record/chats.json', bytes: json(chats) },
      ...botMoveRegistrationEntries(runtime, bot, targetPlatform),
      {
        path: 'mail/held.json',
        bytes: json([
          ...(await readHeldMail(moveId)),
          ...(await botMoveUnsentMessages(runtime, bot))
        ])
      },
      { path: 'rows/items.json', bytes: json(await botItems.store().exportMoveRows(bot.id)) },
      { path: 'rows/work.json', bytes: json(await botWork.moveStore().exportMoveRows(bot.id)) },
      ...home.entries,
      ...transcripts.flatMap((chat) => chat.files),
      // An upload an earlier move already put in the home is in it once.
      ...(await botMoveChatJournalEntries(transcripts.map((chat) => chat.sessionId))).filter(
        (entry) => !home.entries.some((own) => own.path === entry.path)
      )
    ]
    const path = join(botMoveFolder(moveId), 'outbox', 'bot.orcamove')
    const { sha256, key, bytes } = await writeBotMovePackage({
      outputPath: path,
      moveId,
      botName: bot.name,
      rowSchemas: await botMoveRowSchemas(runtime),
      entries
    })
    return { path, sha256, key, bytes, fingerprint, leftovers }
  } finally {
    await rm(snapshot, { recursive: true, force: true })
  }
}
