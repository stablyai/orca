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
  const roots = [botsRoot, await realpath(botsRoot).catch(() => botsRoot)]
  const bot = host
    .bots()
    .find((entry) => roots.some((root) => join(botHomeFolder(entry, root), 'MEMORY.md') === path))
  const replaced = bot ? await fs.readText(path).catch(() => null) : null
  if (!bot || replaced === null) {
    return null
  }
  return (saved) => {
    // Before any chat read MEMORY.md, the record starts from the file this save replaced.
    record.started(bot.id, replaced)
    void record
      .change(bot.id, botHomeFolder(bot, botsRoot), { kind: 'owner' }, (file) => {
        // The save already wrote the file; keep only what it still shows, so a later write wins.
        const facts = botMemoryFactKeys(file)
        const shown = (line: BotMemoryLine) => facts.has(botMemoryLineKey(line) ?? '')
        const { added, removed } = botMemoryChange(replaced, saved)
        return { added: added.filter(shown), removed: removed.filter((line) => !shown(line)) }
      })
      .catch((error: unknown) => {
        console.warn('[bots] MEMORY.md save not recorded', error)
      })
  }
}
