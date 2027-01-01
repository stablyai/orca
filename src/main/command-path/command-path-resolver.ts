import { realpath, stat } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { isRunnableCommandAsync } from '#shared/shell/command-resolution/cli-fs-reads'
import {
  getExecutableNames,
  isAntigravityIdeLauncher,
  isVsCodeCopilotShim,
  mayBeAntigravityIde,
  stripWindowsPathQuotes
} from '#shared/shell/command-resolution/node-cli-command-resolution'
import { isRunnableWindowsAppExecutionAlias } from '#shared/shell/command-resolution/windows-app-execution-alias'
import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { directoryNameKey } from './command-path-directory'
import { readDetectionDirectoryViaWorker } from './command-path-directory-worker-client'
import { readWindowsDiscoveryPath } from '../pty/environment/windows-app-path'

export type ResolveCommandOptions = {
  /** Defaults to `process.platform`. Lets tests exercise the win32 lookup on posix. */
  platform?: NodeJS.Platform
  /** Env whose PATH/PATHEXT to search. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv
  /** Optional cwd for scope checks (never searched ahead of PATH for bare commands). */
  cwd?: string
  /** Stop after this many matches; defaults to the complete list. */
  maxResults?: number
}

// Windows environment keys are case-insensitive even though this Record is not.
function readEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const direct = env[key]
  if (direct !== undefined) {
    return direct
  }
  const lowerKey = key.toLowerCase()
  return Object.entries(env).find(([envKey]) => envKey.toLowerCase() === lowerKey)?.[1]
}

const readDiscoveryPathEnv = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string =>
  readWindowsDiscoveryPath(env, platform) ?? readEnvCaseInsensitive(env, 'PATH') ?? ''

function getWindowsPathSearchExtensions(env: NodeJS.ProcessEnv, command: string): string[] {
  const pathext = readEnvCaseInsensitive(env, 'PATHEXT') ?? '.EXE;.CMD;.BAT;.COM'
  const extensions = pathext.split(';').filter((ext) => ext.length > 0)
  // Like libuv, only a dot in the basename permits an exact-name match, so a dotted parent
  // (`node_modules\.bin\prettier`) cannot select the extensionless POSIX shim.
  if (path.win32.basename(command).includes('.')) {
    extensions.unshift('')
  }
  return extensions
}

/** Agent CLI fallback also checks a literal executable name without an extension. */
function getWindowsBatchDetectionExtensions(env: NodeJS.ProcessEnv, command: string): string[] {
  return [
    ...new Set([
      ...getWindowsPathSearchExtensions(env, command),
      ...getExecutableNames('win32', command).map((name) => name.slice(command.length))
    ])
  ]
}

type LocalCommandSelection = {
  scope: string
  selected?: { binary: string; stamp: string; cwd?: string }
}

const localCommandSelections = new Map<string, LocalCommandSelection>()

function selectionScope(options: ResolveCommandOptions): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const isWin = platform === 'win32'
  const pathValue = readDiscoveryPathEnv(env, platform)
  const pathApi = isWin ? path.win32 : path.posix
  const needsCwd = pathValue
    .split(isWin ? ';' : ':')
    .some((dir) => !pathApi.isAbsolute(isWin ? stripWindowsPathQuotes(dir) : dir))
  return JSON.stringify([
    platform,
    pathValue,
    isWin ? readEnvCaseInsensitive(env, 'PATHEXT') : null,
    env.HOME,
    env.USERPROFILE,
    homedir(),
    needsCwd ? (options.cwd ?? process.cwd()) : null
  ])
}

function commandFileStamp(stats: Stats): string {
  return [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs, stats.mode].join(':')
}

/** Publish only a successful version probe; a newer probe supersedes an older one. */
export function beginLocalCommandSelection(
  command: string
): (binary: string | null) => Promise<void> {
  if (command !== 'gh' && command !== 'glab') {
    return async () => {}
  }
  const scope = selectionScope({})
  const probeCwd = process.cwd()
  const previous = localCommandSelections.get(command)
  const selection: LocalCommandSelection = {
    scope,
    selected: previous?.scope === scope ? previous.selected : undefined
  }
  localCommandSelections.set(command, selection)
  return async (binary) => {
    if (localCommandSelections.get(command) !== selection) {
      return
    }
    if (binary === null || !path.isAbsolute(binary)) {
      delete selection.selected
      return
    }
    try {
      const stats = await stat(binary)
      if (localCommandSelections.get(command) === selection) {
        const cwd =
          process.platform === 'win32' &&
          path.win32.resolve(path.win32.dirname(binary)).toLowerCase() ===
            path.win32.resolve(probeCwd).toLowerCase()
            ? probeCwd
            : undefined
        // Only a current-directory CLI needs to stay tied to the probe's folder.
        selection.selected = stats.isFile()
          ? { binary, stamp: commandFileStamp(stats), cwd }
          : undefined
      }
    } catch {
      // A binary removed during the probe must not become the runtime selection.
      if (localCommandSelections.get(command) === selection) {
        delete selection.selected
      }
    }
  }
}

/** Whether a probe selected a binary for this command; no filesystem check. */
export function hasLocalCommandSelection(command: string): boolean {
  return localCommandSelections.get(command)?.selected !== undefined
}

export function isCliSelectionStale(command: string): boolean {
  const selection = localCommandSelections.get(command)
  return selection !== undefined && selection.scope !== selectionScope({})
}

/** Native execution reuses preflight's selection without probing or replaying the operation. */
export async function resolveSelectedLocalCommand(
  command: string,
  options: ResolveCommandOptions = {}
): Promise<string> {
  const selection = localCommandSelections.get(command)
  const selected = selection?.selected
  if (!selected || selection.scope !== selectionScope(options)) {
    return command
  }
  if (
    selected.cwd &&
    path.win32.resolve(options.cwd ?? process.cwd()).toLowerCase() !==
      path.win32.resolve(selected.cwd).toLowerCase()
  ) {
    return command
  }
  try {
    const stats = await stat(selected.binary)
    if (commandFileStamp(stats) === selected.stamp) {
      return selected.binary
    }
  } catch {
    // Missing or replaced binaries require a fresh version probe.
  }
  if (selection.selected === selected) {
    delete selection.selected
  }
  return command
}

async function isExecutableFile(candidate: string, platform: NodeJS.Platform): Promise<boolean> {
  if (platform !== 'win32') {
    return isRunnableCommandAsync(platform, candidate)
  }
  try {
    // Follow symlinked CLIs to their real targets.
    const stats = await stat(candidate)
    if (stats.isDirectory()) {
      // PATH directories are not executable files despite their search bit.
      return false
    }
    // Extension membership already enforced by the PATHEXT permutation.
    return stats.isFile()
  } catch (error) {
    return isRunnableWindowsAppExecutionAlias(candidate, error)
  }
}

/** An executable file that is not another program by a bare command's name. */
async function isBareCommandFile(
  command: string,
  candidate: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  if (!(await isExecutableFile(candidate, platform))) {
    return false
  }
  return !(
    mayBeAntigravityIde(platform, command) &&
    isAntigravityIdeLauncher(await realpath(candidate).catch(() => candidate))
  )
}

export async function isCommandOnLocalPath(
  command: string,
  options: ResolveCommandOptions = {}
): Promise<boolean> {
  return (await findLocalCommandPaths(command, options, true)).length > 0
}

const DIRECT_DETECTION_COMMAND_LIMIT = 4

// Real Windows hosts get native separators (and keep UNC roots);
// synthetic win32 lookups on POSIX hosts keep POSIX joins.
const joinCandidatePath = (isWin: boolean, dir: string, name: string): string =>
  (isWin ? path.join : path.posix.join)(dir, name)

/** Bounded, lazy PATH detection; listings eliminate repeated probes for absence-heavy inventories. */
export async function findCommandsOnLocalPath(
  commands: readonly string[],
  options: ResolveCommandOptions = {}
): Promise<Set<string>> {
  const found = new Set<string>()
  const bareCommands = new Set<string>()
  const isWin = (options.platform ?? process.platform) === 'win32'
  for (const command of commands.filter(Boolean)) {
    if (command.includes('/') || (isWin && command.includes('\\'))) {
      if (await isCommandOnLocalPath(command, options)) {
        found.add(command)
      }
    } else {
      bareCommands.add(command)
    }
  }
  if (bareCommands.size === 0) {
    return found
  }

  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const isAbsolute = isWin ? path.win32.isAbsolute : path.posix.isAbsolute
  const pathDirs = readDiscoveryPathEnv(env, platform)
    .split(isWin ? ';' : ':')
    // The install-dir fallback also searches trimmed PATH entries.
    .flatMap((dir) => [dir, dir.trim()])
    .map((dir) => (isWin ? stripWindowsPathQuotes(dir) : dir))
  const searchDirs = [...new Set(pathDirs.filter(isAbsolute))]
  const extensions = new Map(
    [...bareCommands].map((command) => [
      command,
      isWin ? getWindowsBatchDetectionExtensions(env, command) : ['']
    ])
  )

  const allFound = Promise.withResolvers<void>()
  const scanDirectory = async (dir: string): Promise<void> => {
    if (bareCommands.size === 0) {
      return
    }
    const names =
      !isWin && bareCommands.size <= DIRECT_DETECTION_COMMAND_LIMIT
        ? null
        : await readDetectionDirectoryViaWorker(dir)
    await Promise.all(
      [...bareCommands].map(async (command) => {
        const seenCandidates = new Set<string>()
        for (const ext of extensions.get(command) ?? []) {
          const wanted = command + ext
          const listed = names?.get(directoryNameKey(wanted))
          if (names !== null && listed === undefined) {
            continue
          }
          // POSIX stat must decide volume case sensitivity, even for a folded-name match.
          const candidate = joinCandidatePath(isWin, dir, isWin ? (listed ?? wanted) : wanted)
          const candidateKey = isWin ? candidate.toLowerCase() : candidate
          if (seenCandidates.has(candidateKey) || isVsCodeCopilotShim(platform, candidate)) {
            continue
          }
          seenCandidates.add(candidateKey)
          if (await isBareCommandFile(command, candidate, platform)) {
            found.add(command)
            bareCommands.delete(command)
            if (bareCommands.size === 0) {
              allFound.resolve()
            }
            break
          }
        }
      })
    )
  }
  // Preserve first-directory hits; overlap later absence scans without waiting on unrelated ones.
  if (searchDirs.length > 0) {
    await scanDirectory(searchDirs[0])
    await Promise.race([
      allFound.promise,
      forEachWithConcurrency(
        searchDirs.slice(1),
        commands.length <= DIRECT_DETECTION_COMMAND_LIMIT ? 1 : 4,
        scanDirectory
      )
    ])
  }
  return found
}

/** The absolute path `isCommandOnLocalPath` found, or null. */
export const resolveCommandOnLocalPath = async (
  command: string,
  options: ResolveCommandOptions = {}
): Promise<string | null> => (await findLocalCommandPaths(command, options, true))[0] ?? null

/** Ordered, deduplicated candidates, including executable shims that may fail to run. */
export const listLocalCommandPaths = (
  command: string,
  options: ResolveCommandOptions = {}
): Promise<string[]> => findLocalCommandPaths(command, options, false)

async function findLocalCommandPaths(
  command: string,
  options: ResolveCommandOptions,
  stopAtFirst: boolean
): Promise<string[]> {
  if (!command) {
    return []
  }
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const isWin = platform === 'win32'
  // Use the requested platform's absolute-path rules, not the test host's.
  const isAbsolute = isWin ? path.win32.isAbsolute : path.posix.isAbsolute
  const hasPathSeparator = command.includes('/') || (isWin && command.includes('\\'))
  const rawPathDirs = readDiscoveryPathEnv(env, platform).split(isWin ? ';' : ':')
  const pathDirs = isWin ? rawPathDirs.map(stripWindowsPathQuotes) : rawPathDirs
  // Separators bypass PATH; bare commands search PATH only so repo-planted binaries in cwd never shadow PATH on Windows.
  const searchDirs = hasPathSeparator ? [''] : pathDirs
  const extensions = isWin ? getWindowsPathSearchExtensions(env, command) : ['']

  const found: string[] = []
  const seen = new Set<string>()
  for (const dir of searchDirs) {
    for (const ext of extensions) {
      const candidate = joinCandidatePath(isWin, dir, command) + ext
      // Preserve the prior where/which absolute-resolution filter.
      const candidateKey = isWin ? candidate.toLowerCase() : candidate
      if (!isAbsolute(candidate) || seen.has(candidateKey)) {
        continue
      }
      seen.add(candidateKey)
      // A command with a separator never equals a bare name, so a chosen path is kept.
      if (await isBareCommandFile(command, candidate, platform)) {
        found.push(candidate)
        if (stopAtFirst || found.length >= (options.maxResults ?? Infinity)) {
          return found
        }
      }
    }
  }
  return found
}
