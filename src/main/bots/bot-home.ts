// A bot's home folder: what it is (SOUL.md), what it remembers (MEMORY.md, memory/) and the files that point its agent at both.
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { BOT_MEMORY_SEED_INTRO } from '../../shared/bot-memory-lines'
import type { Bot } from '../../shared/bot-types'
import { type BotRosterEntry, botRosterFields, soulSpecialty } from '../../shared/bot-roster'
import { starterSoul } from '../../shared/bot-soul'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import { collapseHomePath } from '../../shared/skills/bundled/bundled-skill-locations'
import { getDiskBaselineSignature } from '../../shared/file-write/disk-baseline-signature'
import { publishIfUnchanged, withKeptOrcaBlock } from '../acp/launch/acp-folder-context-file'
import { writeLocalTextFileWithDiskPrecondition } from '../filesystem/local-file-io/local-disk-write-precondition'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { InvalidArgumentError } from '../runtime/rpc/rpc-argument-errors'
import { profileStateRoot, type ProfileStatePaths } from './profile-state-root'

type BotFileStamp = { size: number; mtimeMs: number; ctimeMs?: number; ino?: number }

/** The disk a bot home lives on; only this computer's today, an SSH/WSL adapter later. */
export type BotHomeFilesystem = {
  /** Null when the file is missing or unreadable. */
  readText(path: string): Promise<string | null>
  /** Null when the file is missing or unreadable. */
  readBytes(path: string): Promise<Buffer | null>
  /** A folder's entry names; none when it is missing or unreadable. */
  listNames(path: string): Promise<string[]>
  /** A file's size and last change; null when it is missing or unreadable. */
  statFile(path: string): Promise<BotFileStamp | null>
  /** True only when the file is known not to exist (`isDefinitiveAbsence`), not merely unreadable. */
  fileMissing(path: string): Promise<boolean>
  writeBytes(path: string, bytes: Uint8Array): Promise<void>
  /** Replaces the file whole or not at all: a crash mid-write leaves the old one. */
  replaceBytes(path: string, bytes: Uint8Array): Promise<void>
  /** `exclusive` leaves an existing file untouched and reports false. */
  writeText(path: string, text: string, options?: { exclusive?: boolean }): Promise<boolean>
  /** Writes `text` only if the file still holds `expected`; false when it changed meanwhile. */
  replaceText(path: string, expected: string, text: string): Promise<boolean>
  /** Replaces the file whole, so a reader never sees a part-written one, and only while it still
   *  holds `expected` (null: it is still missing); false, changing nothing, when it changed. */
  replaceTextIfUnchanged(path: string, expected: string | null, text: string): Promise<boolean>
  /** Creates missing parents; false when `path` itself already existed, so two creators never share it. */
  reserveDirectory(path: string): Promise<boolean>
  makeDirectory(path: string): Promise<void>
  removeTree(path: string): Promise<void>
}

export const localBotHomeFilesystem: BotHomeFilesystem = {
  readText: (path) => readFile(path, 'utf8').catch(() => null),
  readBytes: (path) => readFile(path).catch(() => null),
  listNames: (path) => readdir(path).catch(() => []),
  statFile: (path) =>
    stat(path).then(
      ({ size, mtimeMs, ctimeMs, ino }) => ({ size, mtimeMs, ctimeMs, ino }),
      () => null
    ),
  fileMissing: (path) => stat(path).then(() => false, isDefinitiveAbsence),
  writeBytes: (path, bytes) => writeFile(path, bytes),
  replaceBytes: (path, bytes) => writeFileDurable(durableWriteTempPath(path), path, bytes),
  writeText: async (path, text, options) => {
    try {
      await writeFile(path, text, options?.exclusive ? { flag: 'wx' } : undefined)
      return true
    } catch (error) {
      if (options?.exclusive && errnoCodeOrUnknown(error) === 'EEXIST') {
        return false
      }
      throw error
    }
  },
  replaceText: async (path, expected, text) =>
    (
      await writeLocalTextFileWithDiskPrecondition(path, text, {
        expectedSignature: getDiskBaselineSignature(expected)
      })
    ).ok,
  replaceTextIfUnchanged: (path, expected, text) => publishIfUnchanged(path, expected, text),
  reserveDirectory: async (path) => {
    await mkdir(dirname(path), { recursive: true })
    try {
      await mkdir(path)
      return true
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'EEXIST') {
        return false
      }
      throw error
    }
  },
  makeDirectory: async (path) => {
    await mkdir(path, { recursive: true })
  },
  removeTree: (path) => rm(path, { recursive: true, force: true })
}

export type BotsRootPaths = ProfileStatePaths

/** The hidden Bots project group's folder: `~/.orca/bots` for every profile a real setup runs on
 *  (desktop, shared dev, orcad's defaults, shared-home servers), `<userData>/bots` for any other
 *  data folder, so isolated runs never write into the real setup. */
export function botsRootFolder(paths: BotsRootPaths = currentBotsRootPaths()): string {
  return join(profileStateRoot(paths), 'bots')
}

function currentBotsRootPaths(): BotsRootPaths {
  return {
    userData: getCanonicalUserDataPath(),
    appData: getAppEnvironment().getPath('appData'),
    home: homedir(),
    xdgDataHome: process.env.XDG_DATA_HOME || undefined
  }
}

/** Bots are listed as bots, never as a project. */
export function isBotsProjectGroup(
  group: Pick<ProjectGroup, 'parentPath' | 'connectionId'>,
  botsRoot: string = botsRootFolder()
): boolean {
  return (
    !group.connectionId &&
    typeof group.parentPath === 'string' &&
    normalizeRuntimePathForComparison(group.parentPath) ===
      normalizeRuntimePathForComparison(botsRoot)
  )
}

/** `<bots root>/<bot.folder>`. */
export function botHomeFolder(
  bot: Pick<Bot, 'folder'>,
  botsRoot: string = botsRootFolder()
): string {
  return join(botsRoot, bot.folder)
}

export type BotSpecialty = {
  path: string
  requested: number
  observed: number
  current?: BotFileStamp & { specialty: Promise<string | null> }
}

export async function readBotRoster(
  bots: readonly Bot[],
  filesystem: BotHomeFilesystem,
  root: string,
  specialties: Map<string, BotSpecialty>
): Promise<BotRosterEntry[]> {
  async function rosterSpecialty(bot: Bot): Promise<string | null> {
    const path = join(botHomeFolder(bot, root), 'SOUL.md')
    let slot = specialties.get(bot.id)
    if (slot?.path !== path) {
      slot = { path, requested: 0, observed: 0 }
      specialties.set(bot.id, slot)
    }
    // A removed or replaced slot stays detached even if its stat or read finishes later.
    const revision = ++slot.requested
    const stamp = await filesystem.statFile(path)
    slot.observed = Math.max(revision, slot.observed)
    const cached = slot.current
    if (
      stamp &&
      cached &&
      cached.size === stamp.size &&
      cached.mtimeMs === stamp.mtimeMs &&
      cached.ctimeMs === stamp.ctimeMs &&
      cached.ino === stamp.ino
    ) {
      return cached.specialty
    }
    if (!stamp || revision < slot.observed) {
      if (revision === slot.observed) {
        slot.current = undefined
      }
      return soulSpecialty(await filesystem.readText(path))
    }
    const specialty: Promise<string | null> = filesystem.readText(path).then(
      (text) => {
        if (text === null && slot.current?.specialty === specialty) {
          slot.current = undefined
        }
        return soulSpecialty(text)
      },
      (error) => {
        if (slot.current?.specialty === specialty) {
          slot.current = undefined
        }
        throw error
      }
    )
    slot.current = { ...stamp, specialty }
    return specialty
  }

  const present = new Set(bots.map((bot) => bot.id))
  for (const id of specialties.keys()) {
    if (!present.has(id)) {
      specialties.delete(id)
    }
  }
  return Promise.all(
    bots.map(async (bot) => ({
      ...botRosterFields(bot),
      specialty: await rosterSpecialty(bot)
    }))
  )
}

type BotHomeFile = { path: string; text: string }

/** Apostrophes in single quotes, in the shells a bot's agent runs here; cmd.exe has none. */
export const BOT_SHELL_QUOTING =
  process.platform === 'win32'
    ? "write an apostrophe as `''` in PowerShell or `'\\''` in Bash; cmd.exe has no single quotes, so use double quotes there"
    : "write an apostrophe as `'\\''`"

/** Orca owns these and rewrites them whenever they differ. */
export function generatedBotHomeFiles(bot: Bot): BotHomeFile[] {
  const clearedLook = bot.avatarRevision ? null : undefined
  return [
    {
      path: 'AGENTS.md',
      text: [
        `# ${bot.name}`,
        '',
        `You are ${bot.name}, a bot that runs in Orca. This folder is your home.`,
        '',
        '- SOUL.md says who you are and how you work. When your owner changes how you work, update it to match.',
        '- MEMORY.md is your memory: one line per fact, details in memory/<topic>.md.',
        `- Keep it current: date new lines, never store secrets. Remove or replace a line with \`orca bot memory forget --fact '<its words>'\` (single quotes, so the shell runs nothing in them; ${BOT_SHELL_QUOTING}); a line taken out any other way is put back.`,
        '',
        'Orca writes this file, CLAUDE.md and bot.json; edits to them are replaced.',
        ''
      ].join('\n')
    },
    { path: 'CLAUDE.md', text: '@AGENTS.md\n' },
    {
      path: 'bot.json',
      text: `${JSON.stringify(
        {
          id: bot.id,
          name: bot.name,
          agent: bot.agent,
          avatar: bot.avatar,
          avatarColor: bot.avatarColor ?? clearedLook,
          avatarOutfit: bot.avatarOutfit ?? clearedLook,
          generatedOverMascot: bot.generatedOverMascot,
          avatarRevisionEpoch: bot.avatarRevisionEpoch,
          // Kept here as well as in the record, which saves on a debounce: after a crash the higher of
          // the two is still at least every revision a write acknowledged.
          ...(bot.avatarRevision ? { avatarRevision: bot.avatarRevision } : {}),
          members: bot.members,
          ...(bot.skillProjects?.length ? { skillProjects: bot.skillProjects } : {})
        },
        null,
        2
      )}\n`
    }
  ]
}

/** The user's own; written only when missing, so a re-created bot keeps its soul and memory. A bot
 *  made from a template or proposal starts with that soul instead of the starter. */
export function seededBotHomeFiles(bot: Bot, soul?: string): BotHomeFile[] {
  return [
    {
      path: 'SOUL.md',
      text: soul ?? starterSoul(bot.name)
    },
    { path: 'MEMORY.md', text: BOT_MEMORY_SEED }
  ]
}

export const BOT_MEMORY_SEED = `# Memory\n\n${BOT_MEMORY_SEED_INTRO}\n`

/** Safe to repeat: seeded files are never overwritten and generated ones are written only on change. */
export async function writeBotHome(
  fs: BotHomeFilesystem,
  folder: string,
  bot: Bot,
  soul?: string
): Promise<void> {
  await assertBotOwnsHome(fs, folder, bot.id)
  await fs.makeDirectory(join(folder, 'memory'))
  for (const file of seededBotHomeFiles(bot, soul)) {
    await fs.writeText(join(folder, file.path), file.text, { exclusive: true })
  }
  for (const file of generatedBotHomeFiles(bot)) {
    const path = join(folder, file.path)
    if (file.path === 'AGENTS.md') {
      await writeBotAgentsFile(fs, path, file.text, bot.agent === 'doubao')
      continue
    }
    const existing = await fs.readText(path)
    if (existing !== file.text) {
      await fs.writeText(path, file.text)
    }
  }
}

// A Doubao start that keeps rewriting the file wins every pass it lands in; the next save retries.
const AGENTS_SAVE_PASSES = 3

/** Rewrites `AGENTS.md` from the text it holds. A Doubao chat keeps its standing instructions in
 *  that file's Orca block and rereads it on every turn, so while the bot runs on Doubao the block
 *  stays; a bot that moved to another agent drops it, since nothing in its home reads it any more.
 *  The save goes in whole and only over the text it was built from, so a Doubao start landing
 *  meanwhile keeps its block and the next pass builds on it. */
async function writeBotAgentsFile(
  fs: BotHomeFilesystem,
  path: string,
  text: string,
  keepOrcaBlock: boolean
): Promise<void> {
  for (let pass = 0; pass < AGENTS_SAVE_PASSES; pass++) {
    const existing = await fs.readText(path)
    const next = keepOrcaBlock ? withKeptOrcaBlock(existing, text) : text
    if (existing === next || (await fs.replaceTextIfUnchanged(path, existing, next))) {
      return
    }
  }
}

/** Refuses an edit of a saved bot whose home is gone: remaking it would leave an empty bot in its place. */
export async function assertBotHomePresent(
  folder: string,
  fs: Pick<BotHomeFilesystem, 'fileMissing'> = localBotHomeFilesystem
): Promise<void> {
  if (await fs.fileMissing(folder)) {
    throw new InvalidArgumentError(
      `This bot's folder was moved or deleted. Restore it to ${collapseHomePath(folder, homedir())} to make changes.`
    )
  }
}

/** Refuses a home whose bot.json names another bot; a missing one (new or partly removed home) is this bot's. */
export async function assertBotOwnsHome(
  fs: BotHomeFilesystem,
  folder: string,
  botId: string
): Promise<void> {
  const text = await fs.readText(join(folder, 'bot.json'))
  let id: unknown
  try {
    const record: unknown = text === null ? null : JSON.parse(text)
    id = typeof record === 'object' && record !== null && 'id' in record ? record.id : undefined
  } catch {
    id = undefined
  }
  if (typeof id === 'string' && id !== botId) {
    throw new Error('bot_folder_not_owned')
  }
}
