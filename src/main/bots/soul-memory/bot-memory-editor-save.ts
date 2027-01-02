// An owner's save of a bot's MEMORY.md from an editor tab (Open as file, the file explorer) is a
// change like a Settings edit: recorded as theirs, so no turn end puts back a line it took out.
import { readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  botMemoryChange,
  botMemoryFactKeys,
  type BotMemoryLine,
  botMemoryLineKey
} from '#shared/bot-memory-lines'
import type { Bot } from '#shared/bot-types'
import { type BotHomeFilesystem, botHomeFolder } from '../workspaces/bot-home'
import type { BotMemoryRecord } from './bot-memory-record'
import type { BotSoulRecord } from './bot-soul-record'

/** Per MEMORY.md path, the editor save that landed last and the text it wrote, until it is recorded. */
const landed = new Map<string, { order: number; text: string }>()
let saves = 0

/** How many saves' texts are held; for tests. */
export const heldBotMemorySaves = (): number => landed.size

/** The bot whose home holds `path`: by name, then under the resolved bots root, and only then
 *  through a bot home that is itself a symlink, resolving just those. */
async function botForHomeFile<T extends Pick<Bot, 'folder'>>(
  path: string,
  bots: readonly T[],
  botsRoot: string
): Promise<T | undefined> {
  const under = (root: string) =>
    bots.find((entry) => join(botHomeFolder(entry, root), basename(path)) === path)
  const found = under(botsRoot) ?? under(await realpath(botsRoot).catch(() => botsRoot))
  if (found) {
    return found
  }
  // A bots root that can't be listed still has homes to resolve: then every one is a candidate.
  const entries = await readdir(botsRoot, { withFileTypes: true }).catch(() => null)
  const linked = entries && new Set(entries.filter((e) => e.isSymbolicLink()).map((e) => e.name))
  const homes = await Promise.all(
    bots
      .filter((entry) => !linked || linked.has(entry.folder))
      .map(async (entry) => {
        const home = await realpath(botHomeFolder(entry, botsRoot)).catch(() => null)
        return home !== null && join(home, basename(path)) === path ? entry : undefined
      })
  )
  return homes.find((entry) => entry !== undefined)
}

/** What records a local editor write of `path` (as given, or with symlinks resolved) once it lands:
 *  for a bot's SOUL.md or MEMORY.md, what the save changed from the file it replaces, as its editor's change.
 *  Null for any other file, or when that file can't be read. */
export async function botHomeEditorSave(
  path: string,
  host: {
    bots: () => readonly Pick<Bot, 'id' | 'folder'>[]
    botsRoot: () => string
    fs: Pick<BotHomeFilesystem, 'readText' | 'fileMissing'>
    record: Pick<BotMemoryRecord, 'change' | 'started'>
    soul: Pick<BotSoulRecord, 'hears' | 'wrote'>
    /** Never the owner's memory change, which only the owner makes. */
    byTeammate?: boolean
  }
): Promise<((saved: string) => void) | null> {
  const isSoul = basename(path) === 'SOUL.md'
  if (!isSoul && (basename(path) !== 'MEMORY.md' || host.byTeammate)) {
    return null
  }
  const { fs, record, soul } = host
  const bots = isSoul ? host.bots().filter(({ id }) => soul.hears(id)) : host.bots()
  if (bots.length === 0) {
    return null
  }
  const botsRoot = host.botsRoot()
  // A bot home, or the bots root above it, may be a symlink; the save gets the resolved path.
  const found = await botForHomeFile(path, bots, botsRoot)
  // Sharing may have ended meanwhile, and a private bot's soul is not read.
  const bot = isSoul && found && !soul.hears(found.id) ? undefined : found
  const read = bot ? await fs.readText(path).catch(() => null) : null
  // A soul that was deleted comes back as all new; a file that can't be read says nothing.
  const replaced = isSoul && bot && read === null && (await fs.fileMissing(path)) ? '' : read
  if (!bot || replaced === null) {
    return null
  }
  if (isSoul) {
    const folder = botHomeFolder(bot, botsRoot)
    return (after) => soul.wrote(bot.id, folder, { kind: 'editor' }, { before: replaced, after })
  }
  return (saved) => {
    const order = (saves += 1)
    landed.set(path, { order, text: saved })
    // Before any chat read MEMORY.md, the record starts from the file this save replaced.
    record.started(bot.id, replaced)
    void record
      .change(bot.id, botHomeFolder(bot, botsRoot), { kind: 'owner' }, () => {
        const made = botMemoryChange(replaced, saved)
        const latest = landed.get(path)
        if (!latest || latest.order === order) {
          return made
        }
        // A later editor save wrote the file since: keep only what that save's text still shows,
        // so it wins, whatever a turn end has put back in the file since.
        const facts = botMemoryFactKeys(latest.text)
        const shown = (line: BotMemoryLine) => facts.has(botMemoryLineKey(line) ?? '')
        return {
          added: made.added.filter(shown),
          removed: made.removed.filter((line) => !shown(line))
        }
      })
      .catch((error: unknown) => {
        console.warn('[bots] MEMORY.md save not recorded', error)
      })
      .finally(() => {
        // Only steps of earlier saves read the latest save's text; once it is recorded, drop it.
        if (landed.get(path)?.order === order) {
          landed.delete(path)
        }
      })
  }
}
