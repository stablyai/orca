// What a moved bot's chats leave with their agents on the old computer. Left there, they would show
// as conversations here and hold the place the bot needs when it moves back, so they are put beside
// the move's recovery package, never deleted.
import { mkdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import { copyPath } from '#shared/copy-path'
import { isFileMissing } from '#shared/errors/errno-code'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botMoveGrokSessionPath, isBotMoveFolderChat } from './bot-move-chats'
import { botMoveFolder } from './bot-move-folders'
import { readBotMoveTranscripts } from './bot-move-source-chats'

export type BotMoveRetiredChat = { sessionId: string; path: string }

/** Each chat's own transcript or session folder. A Codex chat's other rollouts may be another
 *  chat's, which keeps them. */
export async function botMoveChatsToRetire(
  runtime: OrcaRuntimeService,
  bot: Bot
): Promise<BotMoveRetiredChat[]> {
  return (await readBotMoveTranscripts(runtime, bot)).flatMap((chat) => {
    const [first] = chat.files
    if (!first?.sourcePath) {
      return []
    }
    let path = first.sourcePath
    if (isBotMoveFolderChat(chat.agent)) {
      const inside = first.path.slice(botMoveGrokSessionPath(chat).length + 1)
      for (const _part of inside.split('/')) {
        path = dirname(path)
      }
    }
    return [{ sessionId: chat.sessionId, path }]
  })
}

/** Safe to repeat: one already put away is gone from its place. Fails while any other is left, since
 *  it would refuse the bot its place when it moves back. */
export async function retireBotMoveChats(
  moveId: string,
  chats: readonly BotMoveRetiredChat[]
): Promise<void> {
  const failures: unknown[] = []
  for (const { sessionId, path } of chats) {
    const folder = join(botMoveFolder(moveId), 'retired', sessionId)
    const kept = join(folder, basename(path))
    try {
      await mkdir(folder, { recursive: true })
      await rename(path, kept).catch(async (error: unknown) => {
        if (!(error instanceof Error && 'code' in error && error.code === 'EXDEV')) {
          throw error
        }
        await copyPath(path, kept, { recursive: true, force: true })
        await rm(path, { recursive: true, force: true })
      })
    } catch (error) {
      if (!isFileMissing(error)) {
        failures.push(error)
      }
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'A moved bot’s old chats couldn’t be put away yet.')
  }
}
