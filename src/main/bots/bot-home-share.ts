// The owner's choice at creation: a new bot starts with its own copies of another bot's SOUL.md and
// memory. Copies, never the same files: each bot's MEMORY.md is tracked on its own, and two bots
// writing one file would put back what the other removed.
import { lstat, mkdir, readdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type { BotCreateParams } from '../../shared/rpc-contract/bots-params'
import { openLocalRegularFile } from '../filesystem/local-file-io/local-regular-file-read'
import { InvalidArgumentError } from '../runtime/rpc/rpc-argument-errors'
import { type Home, ownPath } from './sharing/bot-share-own-path'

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
  return { from: join(botsRoot, source.folder), soul: chosen.soul, memory: chosen.memory }
}

/** The other bot's own file or folder, as the export reads it: never through a link, which could
 *  carry content from anywhere on the computer into a bot that may later be exported. */
async function ownOrRefuse(home: Home, segments: readonly string[]): Promise<string> {
  const path = await ownPath(home, ...segments)
  if (path !== null && path !== 'linked') {
    return path.own
  }
  throw new InvalidArgumentError(
    path === 'linked'
      ? `Could not share ${join(home.path, ...segments)}: it is a link.`
      : `Could not read ${join(home.path, ...segments)} to share it.`
  )
}

/** A failed read is never an empty copy: the caller removes the new home and creates no bot. */
function unreadable(home: Home, segments: readonly string[]): InvalidArgumentError {
  return new InvalidArgumentError(`Could not read ${join(home.path, ...segments)} to share it.`)
}

/** One of the other bot's own files, and only a regular one: opened without blocking, so a FIFO
 *  named like SOUL.md cannot hold the bots queue in `open` until a writer comes. The opened file
 *  must be the very file the validated path names, and that path must still be the bot's own, so a
 *  file or folder swapped for a link after the check is refused; the bytes then come from the
 *  handle, which nothing can swap. */
async function readOwnFile(home: Home, segments: readonly string[]): Promise<Buffer | null> {
  const path = await ownOrRefuse(home, segments)
  const opened = await openLocalRegularFile(path).catch(() => null)
  if (opened === null) {
    return null
  }
  try {
    const again = await ownPath(home, ...segments)
    const named =
      again !== null && again !== 'linked'
        ? await lstat(again.own, { bigint: true }).catch(() => null)
        : null
    const held = await opened.handle.stat({ bigint: true }).catch(() => null)
    if (named === null || held === null || named.dev !== held.dev || named.ino !== held.ino) {
      return null
    }
    return await opened.handle.readFile()
  } catch {
    return null
  } finally {
    await opened.handle.close().catch(() => {})
  }
}

async function copyText(home: Home, name: string, to: string): Promise<void> {
  const bytes = await readOwnFile(home, [name])
  if (bytes === null) {
    throw unreadable(home, [name])
  }
  await writeFile(join(to, name), bytes)
}

async function copyTree(home: Home, segments: readonly string[], to: string): Promise<void> {
  const entries = await readdir(await ownOrRefuse(home, segments), {
    withFileTypes: true
  }).catch(() => null)
  if (entries === null) {
    throw unreadable(home, segments)
  }
  await mkdir(to, { recursive: true })
  for (const entry of entries) {
    const next = [...segments, entry.name]
    if (entry.isDirectory()) {
      await copyTree(home, next, join(to, entry.name))
      continue
    }
    const bytes = await readOwnFile(home, next)
    if (bytes === null) {
      throw unreadable(home, next)
    }
    await writeFile(join(to, entry.name), bytes)
  }
}

/** Throws, leaving the new home as it was seeded, when something to share is missing, unreadable
 *  or a link. */
export async function shareBotSoulAndMemory(share: BotHomeShare, to: string): Promise<void> {
  const real = await realpath(share.from).catch(() => null)
  if (real === null) {
    throw new InvalidArgumentError(`Could not read ${share.from} to share it.`)
  }
  const home: Home = { path: share.from, real }
  if (share.soul) {
    await copyText(home, 'SOUL.md', to)
  }
  if (share.memory) {
    await copyText(home, 'MEMORY.md', to)
    await copyTree(home, ['memory'], join(to, 'memory'))
  }
}
