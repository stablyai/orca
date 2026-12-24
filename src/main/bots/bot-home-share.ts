// The owner's choice at creation: a new bot starts with its own copies of another bot's SOUL.md and
// memory. Copies, never the same files: each bot's MEMORY.md is tracked on its own, and two bots
// writing one file would put back what the other removed.
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type { BotCreateParams } from '../../shared/rpc-contract/bots-params'
import { InvalidArgumentError } from '../runtime/rpc/rpc-argument-errors'
import { botHomeFolder, type BotHomeFilesystem } from './bot-home'

type ShareFilesystem = Pick<
  BotHomeFilesystem,
  | 'readText'
  | 'readBytes'
  | 'listNames'
  | 'writeText'
  | 'writeBytes'
  | 'makeDirectory'
  | 'isDirectory'
>

/** `from`: the other bot's home folder. `to`: the new bot's, already seeded. */
export type BotHomeShare = { from: string; soul: boolean; memory: boolean }

/** What a create shares, from the owner's choice; undefined when nothing is. Throws when the bot to
 *  share from is gone, so the new bot is never made without what the owner asked for. */
export function botHomeShareOf(
  bots: readonly Pick<Bot, 'id' | 'folder'>[],
  chosen: BotCreateParams['shareFrom'],
  botsRoot: string
): BotHomeShare | undefined {
  if (!chosen || (!chosen.soul && !chosen.memory)) {
    return undefined
  }
  const source = bots.find((bot) => bot.id === chosen.botId)
  if (!source) {
    throw new InvalidArgumentError('The bot to share from is gone.')
  }
  return { from: botHomeFolder(source, botsRoot), soul: chosen.soul, memory: chosen.memory }
}

async function copyText(fs: ShareFilesystem, from: string, to: string): Promise<void> {
  const text = await fs.readText(from)
  if (text === null) {
    throw new InvalidArgumentError(`Could not read ${from} to share it.`)
  }
  await fs.writeText(to, text)
}

async function copyTree(fs: ShareFilesystem, from: string, to: string): Promise<void> {
  await fs.makeDirectory(to)
  for (const name of await fs.listNames(from)) {
    const source = join(from, name)
    const target = join(to, name)
    if (await fs.isDirectory(source)) {
      await copyTree(fs, source, target)
      continue
    }
    const bytes = await fs.readBytes(source)
    if (bytes === null) {
      throw new InvalidArgumentError(`Could not read ${source} to share it.`)
    }
    await fs.writeBytes(target, bytes)
  }
}

/** Throws, leaving the new home as it was seeded, when something to share can't be read. */
export async function shareBotSoulAndMemory(
  fs: ShareFilesystem,
  share: BotHomeShare,
  to: string
): Promise<void> {
  if (share.soul) {
    await copyText(fs, join(share.from, 'SOUL.md'), join(to, 'SOUL.md'))
  }
  if (share.memory) {
    await copyText(fs, join(share.from, 'MEMORY.md'), join(to, 'MEMORY.md'))
    await copyTree(fs, join(share.from, 'memory'), join(to, 'memory'))
  }
}
