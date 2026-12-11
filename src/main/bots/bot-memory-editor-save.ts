// An owner's save of a bot's MEMORY.md from an editor tab (Open as file, the file explorer) is a
// change like a Settings edit: recorded as theirs, so no turn end puts back a line it took out.
import { realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  botMemoryChange,
  botMemoryFactKeys,
  type BotMemoryLine,
  botMemoryLineKey
} from '../../shared/bot-memory-lines'
import type { Bot } from '../../shared/bot-types'
import { type BotHomeFilesystem, botHomeFolder } from './bot-home'
import type { BotMemoryRecord } from './bot-memory-record'

/** Per MEMORY.md path, the editor save that landed last, and the text it wrote. */
const landed = new Map<string, { order: number; text: string }>()
let saves = 0

/** What records a local editor write of `path` (as given, or with symlinks resolved) once it lands:
 *  for a bot's MEMORY.md, what the save changed from the file it replaces, as the owner's change.
 *  Null for any other file, or when that file can't be read. */
export async function botMemoryEditorSave(
  path: string,
  host: {
    bots: () => readonly Pick<Bot, 'id' | 'folder'>[]
    botsRoot: () => string
    fs: Pick<BotHomeFilesystem, 'readText'>
    record: Pick<BotMemoryRecord, 'change' | 'started'>
  }
): Promise<((saved: string) => void) | null> {
  if (basename(path) !== 'MEMORY.md') {
    return null
  }
  const { fs, record } = host
  const botsRoot = host.botsRoot()
  // A bot home, or the bots root above it, may be a symlink; the save gets the resolved path.
  const matched = await Promise.all(
    host.bots().map(async (entry) => {
      const folder = botHomeFolder(entry, botsRoot)
      const folders = [folder, await realpath(folder).catch(() => folder)]
      return folders.some((home) => join(home, 'MEMORY.md') === path) ? entry : null
    })
  )
  const bot = matched.find((entry) => entry !== null)
  const replaced = bot ? await fs.readText(path).catch(() => null) : null
  if (!bot || replaced === null) {
    return null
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
  }
}
