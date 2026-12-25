import { lstat, mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import {
  insertBeforeAgentArgTerminator,
  removeAgentArgOption
} from '../../shared/agent-session/options/launch/agent-session-option-agent-args'
import { findOptionOccurrence } from '../../shared/cli/command-option-occurrence'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { inspectProcessSignal } from '../daemon/endpoint/identity/daemon-process-inspection'
import { agentModelCatalogScriptEntryIndex } from '../native-chat/agent-model-catalog/agent-model-catalog-script-entry'
import {
  FileTooLargeError,
  NOT_A_REGULAR_FILE_MESSAGE,
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import {
  ensureOwnedTempStagingRoot,
  removeOwnedDirectory,
  sweepExpiredOwnedDirectories
} from '../filesystem/owned-temp-staging-root'
import { qoderUserConfigDir } from '../qoder/qoder-config-dir'

const CRASH_GRACE_MS = 5 * 60_000
const MAX_DISCOVERY_FILE_BYTES = 4 * 1024 * 1024
const MAX_DISCOVERY_DEPTH = 4

const DISCOVERY_CONFIG_FILES = [
  'settings.json',
  '.keychain-salt',
  'installation_id',
  'umid-cache.json',
  'state.json'
] as const

const DISCOVERY_CONFIG_DIRS = ['.auth', '.models'] as const

function isIgnorableEntryError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  if (error.message === NOT_A_REGULAR_FILE_MESSAGE) {
    return true
  }
  const code = 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'EISDIR'
}

function isTransientDiscoveryFile(name: string): boolean {
  return name.endsWith('.lock') || name.endsWith('.tmp') || name === '.credential-transaction'
}

async function copyBoundedRegularFile(source: string, destination: string): Promise<void> {
  const opened = await openLocalRegularFile(source).catch((error: unknown) => {
    if (isIgnorableEntryError(error)) {
      return null
    }
    throw error
  })
  if (!opened) {
    return
  }
  try {
    if (opened.stats.size > MAX_DISCOVERY_FILE_BYTES) {
      return
    }
    const content = await readLocalFileBounded(
      opened.handle,
      MAX_DISCOVERY_FILE_BYTES,
      opened.stats.size
    )
    await writeFile(destination, content, { mode: 0o600 })
  } catch (error) {
    if (error instanceof FileTooLargeError) {
      return
    }
    throw error
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

async function copyDiscoveryTree(
  source: string,
  destination: string,
  depth = 0,
  seenDirs = new Set<string>()
): Promise<void> {
  if (depth > MAX_DISCOVERY_DEPTH) {
    return
  }
  const sourceStats = await lstat(source).catch((error: unknown) => {
    if (isIgnorableEntryError(error)) {
      return null
    }
    throw error
  })
  if (!sourceStats?.isDirectory()) {
    return
  }
  const dirKey = sourceStats.ino ? `${sourceStats.dev}:${sourceStats.ino}` : null
  if (dirKey) {
    if (seenDirs.has(dirKey)) {
      return
    }
    seenDirs.add(dirKey)
  }
  try {
    const entries = await readdir(source).catch((error: unknown) => {
      if (isIgnorableEntryError(error)) {
        return null
      }
      throw error
    })
    if (!entries) {
      return
    }
    await mkdir(destination, { recursive: true, mode: 0o700 })
    for (const name of entries) {
      if (isTransientDiscoveryFile(name)) {
        continue
      }
      const childSource = join(source, name)
      const childDestination = join(destination, name)
      const childStats = await lstat(childSource).catch((error: unknown) => {
        if (isIgnorableEntryError(error)) {
          return null
        }
        throw error
      })
      if (!childStats) {
        continue
      }
      if (childStats.isDirectory()) {
        await copyDiscoveryTree(childSource, childDestination, depth + 1, seenDirs)
      } else if (childStats.isFile()) {
        await copyBoundedRegularFile(childSource, childDestination)
      }
    }
  } finally {
    if (dirKey) {
      seenDirs.delete(dirKey)
    }
  }
}

function resolveUserHome(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === 'win32') {
    const profile = readEnvironmentVariable(env, 'USERPROFILE', platform)?.trim()
    if (profile) {
      return profile
    }
    const drive = readEnvironmentVariable(env, 'HOMEDRIVE', platform)?.trim()
    const homePath = readEnvironmentVariable(env, 'HOMEPATH', platform)?.trim()
    if (drive && homePath) {
      return `${drive}${homePath}`
    }
    return readEnvironmentVariable(env, 'HOME', platform)?.trim() || homedir()
  }
  return readEnvironmentVariable(env, 'HOME', platform)?.trim() || homedir()
}

/** Private staging root for isolated Qoder CN discovery runs that hold copied auth state. */
export async function qoderCnDiscoveryFolder(dataDirectory: string) {
  const root = join(dataDirectory, 'qoder-cn-discovery')
  if (!(await ensureOwnedTempStagingRoot(root))) {
    throw new Error('Qoder CLI China discovery needs a private directory')
  }
  await sweepExpiredOwnedDirectories(root, {
    nowMs: Date.now(),
    ttlMs: CRASH_GRACE_MS,
    ownsEntry: (name) => {
      const match = /^run-([1-9]\d*)-[a-zA-Z0-9._-]{6}$/.exec(name)
      return match !== null && inspectProcessSignal(Number(match[1])) === 'missing'
    }
  })
  const path = await mkdtemp(join(root, `run-${process.pid}-`))
  return {
    path,
    remove: () =>
      removeOwnedDirectory(path).catch((error: unknown) => {
        console.warn('[qoder-cn] discovery folder could not be removed:', error)
      })
  }
}

function explicitConfigDirFromArgs(args: readonly string[]): string | undefined {
  let cursor = 0
  let explicit: string | undefined
  for (;;) {
    const found = findOptionOccurrence(args, ['--config-dir'], true, [], cursor, 'required')
    if (!found) {
      return explicit
    }
    explicit = found.value ?? explicit
    cursor = found.index + found.consumed
  }
}

type QoderCnDiscoveryOptions = {
  command?: string
  prefixArgs?: readonly string[]
}

function splitInterpreterPrefix(
  command: string | undefined,
  prefixArgs: readonly string[]
): { interpreterArgs: string[]; qoderArgs: string[] } {
  if (!command || prefixArgs.length === 0) {
    return { interpreterArgs: [], qoderArgs: [...prefixArgs] }
  }
  const interpreter = basename(command)
    .replace(/\.exe$/i, '')
    .toLowerCase()
  const scriptIndex = agentModelCatalogScriptEntryIndex(interpreter, prefixArgs)
  if (scriptIndex === undefined) {
    return { interpreterArgs: [], qoderArgs: [...prefixArgs] }
  }
  return {
    interpreterArgs: prefixArgs.slice(0, scriptIndex + 1),
    qoderArgs: prefixArgs.slice(scriptIndex + 1)
  }
}

function requireExplicitConfigDir(value: string): string {
  const resolved = resolveAbsoluteDirOverride(value, '')
  if (!resolved) {
    throw new Error('Qoder CLI China model discovery requires an absolute --config-dir')
  }
  return resolved
}

/** Copies auth and settings into a disposable `--config-dir` so probing never rewrites the live `settings.json`. */
export async function qoderCnDiscoveryArgs(
  folder: string,
  args: string[],
  env: Readonly<Record<string, string>>,
  options: QoderCnDiscoveryOptions = {}
): Promise<string[]> {
  const configDir = join(folder, 'config')
  await mkdir(configDir, { recursive: true, mode: 0o700 })

  const prefixArgs = options.prefixArgs ?? []
  const hasCommandPrefix =
    prefixArgs.length > 0 && prefixArgs.every((token, index) => args[index] === token)
  const commandPrefix = hasCommandPrefix ? prefixArgs : []
  const agentArgs = hasCommandPrefix ? args.slice(prefixArgs.length) : args
  const { interpreterArgs, qoderArgs: prefixQoderArgs } = splitInterpreterPrefix(
    options.command,
    commandPrefix
  )
  const qoderArgs = [...prefixQoderArgs, ...agentArgs]
  const explicitConfigDir = explicitConfigDirFromArgs(qoderArgs)
  const sourceDir =
    explicitConfigDir === undefined
      ? qoderUserConfigDir(env, resolveUserHome(env), '.qoder-cn')
      : requireExplicitConfigDir(explicitConfigDir)
  for (const name of DISCOVERY_CONFIG_FILES) {
    await copyBoundedRegularFile(join(sourceDir, name), join(configDir, name))
  }
  for (const name of DISCOVERY_CONFIG_DIRS) {
    await copyDiscoveryTree(join(sourceDir, name), join(configDir, name))
  }

  const kept = removeAgentArgOption('qoder-cn', qoderArgs, ['--config-dir'], undefined, 'required')
  return [
    ...interpreterArgs,
    ...insertBeforeAgentArgTerminator('qoder-cn', kept, ['--config-dir', configDir])
  ]
}
