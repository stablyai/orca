// A bot's home folder: what it is (SOUL.md), what it remembers (MEMORY.md, memory/) and the files that point its agent at both.
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { BOT_MEMORY_SEED_INTRO } from '../../shared/bot-memory-lines'
import type { Bot } from '../../shared/bot-types'
import { starterSoul } from '../../shared/bot-soul'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import {
  assertManagedBotHomePath,
  assertPathInsideBotHome,
  joinBotHomePath
} from './bot-home-containment'
import {
  containedBotHomeFilesystem,
  listContainedDirectoryNames,
  makeRealDirectory,
  readContainedRegularFileBytes,
  readContainedRegularFileText,
  removeRealTree,
  replaceRealTextIfUnchanged,
  reserveRealDirectory,
  resolvePhysicalPathUnderRoot,
  statContainedRegularFile,
  writeRealFileAtomic
} from './bot-home-physical-containment'
import { registerDefaultPhysicalBotHomeFilesystem } from './contained-bot-home-filesystem'

export {
  assertManagedBotHomePath,
  assertPathInsideBotHome,
  joinBotHomePath,
  resolveBotHostPath,
  sameBotHostPath
} from './bot-home-containment'
export { containedBotHomeFilesystem } from './bot-home-physical-containment'

/** The disk a bot home lives on; only this computer's today, an SSH/WSL adapter later. */
export type BotHomeFilesystem = {
  /** Null when the file is missing or unreadable. */
  readText(path: string): Promise<string | null>
  /** Null when the file is missing or unreadable. */
  readBytes(path: string): Promise<Buffer | null>
  /** A folder's entry names; none when it is missing or unreadable. */
  listNames(path: string): Promise<string[]>
  /** A file's size and last change; null when it is missing or unreadable. */
  statFile(path: string): Promise<{ size: number; mtimeMs: number } | null>
  writeBytes(path: string, bytes: Uint8Array): Promise<void>
  /** Replaces the file whole or not at all: a crash mid-write leaves the old one. */
  replaceBytes(path: string, bytes: Uint8Array): Promise<void>
  /** `exclusive` leaves an existing file untouched and reports false. */
  writeText(path: string, text: string, options?: { exclusive?: boolean }): Promise<boolean>
  /** Writes `text` only if the file still holds `expected`; false when it changed meanwhile. */
  replaceText(path: string, expected: string, text: string): Promise<boolean>
  /** Creates missing parents; false when `path` itself already existed, so two creators never share it. */
  reserveDirectory(path: string): Promise<boolean>
  makeDirectory(path: string): Promise<void>
  removeTree(path: string): Promise<void>
  /** Resolves `targetPath` under `rootPath` while rejecting any physical symlink/junction escape. */
  resolveContainedPath?: (rootPath: string, targetPath: string) => Promise<string>
  readTextInRoot?: (path: string, realRoot: string) => Promise<string | null>
  readBytesInRoot?: (path: string, realRoot: string) => Promise<Buffer | null>
  listNamesInRoot?: (path: string, realRoot: string) => Promise<string[]>
  statFileInRoot?: (
    path: string,
    realRoot: string
  ) => Promise<{ size: number; mtimeMs: number } | null>
  writeBytesInRoot?: (path: string, bytes: Uint8Array, realRoot: string) => Promise<void>
  writeTextInRoot?: (
    path: string,
    text: string,
    realRoot: string,
    options?: { exclusive?: boolean }
  ) => Promise<boolean>
  replaceTextInRoot?: (
    path: string,
    expected: string,
    text: string,
    realRoot: string
  ) => Promise<boolean>
  reserveDirectoryInRoot?: (path: string, realRoot: string) => Promise<boolean>
  makeDirectoryInRoot?: (path: string, realRoot: string) => Promise<void>
  removeTreeInRoot?: (path: string, realRoot: string) => Promise<void>
}

function rethrowContainment<T>(fallback: T): (error: unknown) => T {
  return (error: unknown) => {
    if (
      error instanceof Error &&
      (error.message === 'bot_home_symlink_escape' ||
        error.message === 'bot_home_outside_root' ||
        error.message === 'bot_home_file_too_large')
    ) {
      throw error
    }
    return fallback
  }
}

export const localBotHomeFilesystem: BotHomeFilesystem = {
  readText: (path) => readContainedRegularFileText(path).catch(rethrowContainment(null)),
  readBytes: (path) => readContainedRegularFileBytes(path).catch(rethrowContainment(null)),
  listNames: (path) => listContainedDirectoryNames(path).catch(rethrowContainment<string[]>([])),
  statFile: (path) => statContainedRegularFile(path).catch(rethrowContainment(null)),
  writeBytes: async (path, bytes) => {
    await writeRealFileAtomic(path, bytes)
  },
  replaceBytes: async (path, bytes) => {
    await writeRealFileAtomic(path, bytes)
  },
  writeText: (path, text, options) => writeRealFileAtomic(path, text, options),
  replaceText: (path, expected, text) =>
    replaceRealTextIfUnchanged(path, expected, text, (target) =>
      readContainedRegularFileText(target).catch(rethrowContainment(null))
    ),
  reserveDirectory: (path) => reserveRealDirectory(path),
  makeDirectory: (path) => makeRealDirectory(path),
  removeTree: (path) => removeRealTree(path),
  resolveContainedPath: (rootPath, targetPath) =>
    resolvePhysicalPathUnderRoot(rootPath, targetPath),
  readTextInRoot: (path, realRoot) =>
    readContainedRegularFileText(path, realRoot).catch(rethrowContainment(null)),
  readBytesInRoot: (path, realRoot) =>
    readContainedRegularFileBytes(path, realRoot).catch(rethrowContainment(null)),
  listNamesInRoot: (path, realRoot) =>
    listContainedDirectoryNames(path, realRoot).catch(rethrowContainment<string[]>([])),
  statFileInRoot: (path, realRoot) =>
    statContainedRegularFile(path, realRoot).catch(rethrowContainment(null)),
  writeBytesInRoot: async (path, bytes, realRoot) => {
    await writeRealFileAtomic(path, bytes, { realRoot })
  },
  writeTextInRoot: (path, text, realRoot, options) =>
    writeRealFileAtomic(path, text, { ...options, realRoot }),
  replaceTextInRoot: (path, expected, text, realRoot) =>
    replaceRealTextIfUnchanged(
      path,
      expected,
      text,
      (target) => readContainedRegularFileText(target, realRoot).catch(rethrowContainment(null)),
      { realRoot }
    ),
  reserveDirectoryInRoot: (path, realRoot) => reserveRealDirectory(path, realRoot),
  makeDirectoryInRoot: (path, realRoot) => makeRealDirectory(path, realRoot),
  removeTreeInRoot: (path, realRoot) => removeRealTree(path, realRoot)
}

registerDefaultPhysicalBotHomeFilesystem(localBotHomeFilesystem)

/** Production local Bot Home filesystem bound to the current profile's `botsRootFolder()`. */
export const managedLocalBotHomeFilesystem: BotHomeFilesystem = containedBotHomeFilesystem(
  localBotHomeFilesystem,
  () => botsRootFolder()
)

export type BotsRootPaths = {
  userData: string
  appData: string
  home: string
  xdgDataHome?: string
}

// A shared-home SSH server's per-machine data root, `~/.orca-<machine key prefix>`.
const MACHINE_DATA_ROOT = /^\.orca-[a-f0-9]{8}$/u

/** The hidden Bots project group's folder: `~/.orca/bots` for every profile a real setup runs on
 *  (desktop, shared dev, orcad's defaults, shared-home servers), `<userData>/bots` for any other
 *  data folder, so isolated runs never write into the real setup. */
export function botsRootFolder(paths: BotsRootPaths = currentBotsRootPaths()): string {
  // Case-folded: app.setName can recase a default profile's path on case-insensitive disks.
  const comparable = (path: string) => normalizeRuntimePathForComparison(path).toLowerCase()
  const userData = comparable(paths.userData)
  const standardProfiles = [
    join(paths.appData, 'orca'),
    join(paths.appData, 'orca-dev'),
    join(paths.home, '.orca'),
    ...(paths.xdgDataHome ? [join(paths.xdgDataHome, 'Orca')] : [])
  ].map(comparable)
  const machineDataRoot =
    comparable(dirname(paths.userData)) === comparable(paths.home) &&
    MACHINE_DATA_ROOT.test(basename(userData))
  return standardProfiles.includes(userData) || machineDataRoot
    ? join(paths.home, '.orca', 'bots')
    : join(paths.userData, 'bots')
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
  const folder = joinBotHomePath(botsRoot, bot.folder)
  assertManagedBotHomePath(folder, botsRoot, bot.folder)
  return folder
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
        '- SOUL.md says who you are and how you work. Change it only when your owner asks.',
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
  rawFs: BotHomeFilesystem,
  folder: string,
  bot: Bot,
  soul?: string,
  botsRoot: string = botsRootFolder()
): Promise<void> {
  assertManagedBotHomePath(folder, botsRoot, bot.folder)
  const fs = containedBotHomeFilesystem(rawFs, botsRoot)
  await assertBotOwnsHome(fs, folder, bot.id, botsRoot)
  const memoryDir = joinBotHomePath(folder, 'memory')
  assertPathInsideBotHome(folder, memoryDir, botsRoot)
  await fs.makeDirectory(memoryDir)
  for (const file of seededBotHomeFiles(bot, soul)) {
    const target = joinBotHomePath(folder, file.path)
    assertPathInsideBotHome(folder, target, botsRoot)
    await fs.writeText(target, file.text, { exclusive: true })
  }
  for (const file of generatedBotHomeFiles(bot)) {
    const path = joinBotHomePath(folder, file.path)
    assertPathInsideBotHome(folder, path, botsRoot)
    if ((await fs.readText(path)) !== file.text) {
      await fs.writeText(path, file.text)
    }
  }
}

/** Refuses a home whose bot.json names another bot; a missing one (new or partly removed home) is this bot's. */
export async function assertBotOwnsHome(
  rawFs: BotHomeFilesystem,
  folder: string,
  botId: string,
  botsRoot?: string
): Promise<void> {
  const fs = botsRoot !== undefined ? containedBotHomeFilesystem(rawFs, botsRoot) : rawFs
  const botJsonPath = joinBotHomePath(folder, 'bot.json')
  assertPathInsideBotHome(folder, botJsonPath, botsRoot)
  const text = await fs.readText(botJsonPath)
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
