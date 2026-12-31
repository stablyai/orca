// A moving bot's home as its package carries it: every file the owner or the bot put there, but
// Orca's own (AGENTS.md, CLAUDE.md, bot.json, rewritten on the new computer), links (re-made there)
// and workspaces handed to it (handed again there). A text file that looks like it holds a secret
// stops the move, naming the file and line, as sharing does.
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import { localBotHomeFilesystem, writeBotHome } from '../workspaces/bot-home'
import { scanBotText } from '#shared/bots/sharing/bot-text-scan'
import type { BotMovePackageEntry } from './bot-move-package'

/** Orca writes these from the bot record; see generatedBotHomeFiles. */
export const BOT_MOVE_GENERATED_HOME_FILES: ReadonlySet<string> = new Set([
  'AGENTS.md',
  'CLAUDE.md',
  'bot.json'
])

const SCANNED_TEXT_MAX_BYTES = 1024 * 1024

export type BotMoveHome = {
  entries: BotMovePackageEntry[]
  /** `home/<path>:<line>` for each line that looks like a secret. */
  secrets: string[]
  /** Folders left behind because they are workspaces (they hold a .git). */
  workspaces: string[]
}

function looksLikeText(bytes: Buffer): boolean {
  return !bytes.includes(0)
}

/** `snapshot`: a private folder each scanned text file is copied into, exactly as scanned, and
 *  packed from there, so an edit after the scan can't slip in and nothing is held in memory. */
export async function readBotMoveHome(home: string, snapshot?: string): Promise<BotMoveHome> {
  const out: BotMoveHome = { entries: [], secrets: [], workspaces: [] }
  const walk = async (folder: string, relative: string): Promise<void> => {
    const names = (await readdir(folder)).sort()
    if (relative !== '' && names.includes('.git')) {
      out.workspaces.push(relative)
      return
    }
    for (const name of names) {
      const path = join(folder, name)
      const inPackage = relative === '' ? name : `${relative}/${name}`
      if (relative === '' && BOT_MOVE_GENERATED_HOME_FILES.has(name)) {
        continue
      }
      // lstat: a link is never followed out of the home.
      const info = await lstat(path)
      if (info.isDirectory()) {
        await walk(path, inPackage)
        continue
      }
      if (!info.isFile()) {
        continue
      }
      if (info.size <= SCANNED_TEXT_MAX_BYTES) {
        const bytes = await readFile(path)
        if (looksLikeText(bytes)) {
          for (const flag of scanBotText(bytes.toString('utf8'))) {
            if (flag.kind === 'secret') {
              out.secrets.push(`home/${inPackage}:${flag.line}`)
            }
          }
          if (snapshot) {
            const copy = join(snapshot, ...inPackage.split('/'))
            await mkdir(dirname(copy), { recursive: true, mode: 0o700 })
            await writeFile(copy, bytes, { mode: 0o600 })
            out.entries.push({ path: `home/${inPackage}`, sourcePath: copy })
            continue
          }
        }
      }
      out.entries.push({ path: `home/${inPackage}`, sourcePath: path })
    }
  }
  await walk(home, '')
  return out
}

/** Back to the home as bots.create made it: the move's files out, the starter files back. */
export async function resetBotMoveHome(bot: Bot, home: string): Promise<void> {
  for (const name of await readdir(home).catch(() => [])) {
    if (!BOT_MOVE_GENERATED_HOME_FILES.has(name)) {
      await rm(join(home, name), { recursive: true, force: true })
    }
  }
  await writeBotHome(localBotHomeFilesystem, home, bot)
}
