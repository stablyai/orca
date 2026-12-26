// Stamping, normalized path lookup, and stamped cache entries for mise discovery.

import type { Dirent, Stats } from 'node:fs'
import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { createAgentCliCachedLookup, type AgentCliCachedLookup } from './agent-cli-cached-lookup'

const TOOL_VERSIONS_DIR = /^(.*[/\\](?:installs[/\\][^/\\]+|http-tarballs))[/\\]/
const EXTRA_ENV_KEYS = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'HOME', 'USERPROFILE'] as const
const MAX_CONF_D_FILES = 64
const MAX_CONF_D_DIRS = 32
const MAX_CONF_D_DEPTH = 2
const TOML_FILE = /\.toml$/i
const inFlightConfigStamps = new Map<string, Promise<string>>()

export type StampedLookupEntry<T, Extra = undefined> = {
  stamp: string
  fetches: number
  fetchValue: () => Promise<T>
  lookup: AgentCliCachedLookup<T>
  refreshing: Promise<T | null> | null
  extra: Extra
}

export function getStampedLookup<T, Extra = undefined>(
  map: Map<string, StampedLookupEntry<T, Extra>>,
  key: string,
  stamp: string,
  name: string,
  makeExtra: () => Extra,
  makeFetch: (entry: StampedLookupEntry<T, Extra>) => () => Promise<T>
): StampedLookupEntry<T, Extra> {
  const existing = map.get(key)
  if (existing && existing.stamp === stamp) {
    existing.fetchValue = makeFetch(existing)
    return existing
  }
  const created: StampedLookupEntry<T, Extra> = {
    stamp,
    fetches: 0,
    refreshing: null,
    extra: makeExtra(),
    fetchValue: async () => {
      throw new Error('uninitialized')
    },
    lookup: createAgentCliCachedLookup(name, () => {
      created.fetches += 1
      return created.fetchValue()
    })
  }
  created.fetchValue = makeFetch(created)
  map.set(key, created)
  return created
}

export function refreshStampedLookup<T, Extra>(
  entry: StampedLookupEntry<T, Extra>,
  ttlMs: number,
  onInvalidate?: () => void
): Promise<T | null> {
  if (!entry.refreshing) {
    entry.lookup.invalidate()
    onInvalidate?.()
    entry.refreshing = entry.lookup({ onDemandTtlMs: ttlMs }).finally(() => {
      entry.refreshing = null
    })
  }
  return entry.refreshing
}

export function miseEnvKey(
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): string {
  const misePrefix = platform === 'win32' ? /^MISE_/i : /^MISE_/
  const miseKeys = Object.keys(env)
    .filter((key) => misePrefix.test(key))
    .sort()
  return [
    ...EXTRA_ENV_KEYS.map((key) => `${key}=${readEnvironmentVariable(env, key, platform) ?? ''}`),
    ...miseKeys.map((key) => `${key}=${env[key] ?? ''}`)
  ].join('\0')
}

function formatStatStamp(info: Pick<Stats, 'mtimeMs' | 'size' | 'ino' | 'nlink'> | null): string {
  return info ? `${info.mtimeMs}:${info.size}:${info.ino}:${info.nlink}` : ''
}

export async function statStamp(path: string, useLstat = false): Promise<string> {
  return formatStatStamp(await (useLstat ? lstat(path) : stat(path)).catch(() => null))
}

function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function mayBeDirectory(entry: Dirent): boolean {
  return (
    entry.isDirectory() ||
    entry.isSymbolicLink() ||
    (!entry.isFile() &&
      !entry.isFIFO() &&
      !entry.isSocket() &&
      !entry.isBlockDevice() &&
      !entry.isCharacterDevice())
  )
}

// Stamps conf.d and its *.toml entries (following symlinks, bounded BFS) so in-place edits invalidate cache.
async function confDirStamp(dir: string): Promise<string> {
  const topEntries = await readdir(dir, { withFileTypes: true }).catch(() => null)
  if (!topEntries) {
    return '0'
  }
  const parts: string[] = []
  let fileBudget = MAX_CONF_D_FILES
  let dirBudget = MAX_CONF_D_DIRS
  let visitedDirs: Set<string> | null = null

  type QueueItem = {
    currentDir: string
    prefix: string
    depth: number
    entries: Dirent[]
    rootDirStamp?: Promise<string>
  }

  const queue: QueueItem[] = [
    { currentDir: dir, prefix: '', depth: 0, entries: topEntries, rootDirStamp: statStamp(dir) }
  ]

  for (let head = 0; head < queue.length; head += 1) {
    const { currentDir, prefix, depth, entries, rootDirStamp } = queue[head]
    entries.sort((a, b) => compareNames(a.name, b.name))
    const files: { rel: string; fullPath: string }[] = []
    const subdirs: { rel: string; fullPath: string }[] = []

    for (const entry of entries) {
      const { name } = entry
      if (name.startsWith('.')) {
        continue
      }
      const fullPath = join(currentDir, name)
      const rel = prefix ? `${prefix}/${name}` : name
      if (TOML_FILE.test(name)) {
        if (fileBudget > 0) {
          fileBudget -= 1
          files.push({ rel, fullPath })
        }
      } else if (depth < MAX_CONF_D_DEPTH && mayBeDirectory(entry)) {
        subdirs.push({ rel, fullPath })
      }
    }

    const [dirStamp, fileStamps] = await Promise.all([
      rootDirStamp ?? Promise.resolve(null),
      files.length > 0 ? Promise.all(files.map(({ fullPath }) => statStamp(fullPath))) : []
    ])
    if (rootDirStamp) {
      if (!dirStamp) {
        return '0'
      }
      parts.push(dirStamp)
    }
    for (let i = 0; i < files.length; i += 1) {
      parts.push(files[i].rel, fileStamps[i])
    }

    if (subdirs.length === 0 || fileBudget <= 0 || dirBudget <= 0) {
      continue
    }

    if (!visitedDirs) {
      visitedDirs = new Set()
      const rootReal = await realpath(dir).catch(() => null)
      if (rootReal) {
        visitedDirs.add(normalizeRuntimePathForComparison(rootReal))
      }
    }

    const probeCount = Math.min(subdirs.length, dirBudget)
    dirBudget -= probeCount
    const probed = await Promise.all(
      subdirs.slice(0, probeCount).map(async (subdir) => {
        const [info, subReal] = await Promise.all([
          stat(subdir.fullPath).catch(() => null),
          realpath(subdir.fullPath).catch(() => null)
        ])
        if (!info?.isDirectory() || !subReal) {
          return null
        }
        return { subdir, info, normSubReal: normalizeRuntimePathForComparison(subReal) }
      })
    )

    const nextDirs: { subdir: { rel: string; fullPath: string }; info: Stats }[] = []
    for (const item of probed) {
      if (!item || visitedDirs.has(item.normSubReal)) {
        continue
      }
      visitedDirs.add(item.normSubReal)
      nextDirs.push({ subdir: item.subdir, info: item.info })
    }

    const childLists = await Promise.all(
      nextDirs.map(({ subdir }) =>
        readdir(subdir.fullPath, { withFileTypes: true }).catch(() => null)
      )
    )
    for (let i = 0; i < nextDirs.length; i += 1) {
      const childEntries = childLists[i]
      if (!childEntries) {
        continue
      }
      const { subdir, info } = nextDirs[i]
      parts.push(`${subdir.rel}/`, formatStatStamp(info))
      queue.push({
        currentDir: subdir.fullPath,
        prefix: subdir.rel,
        depth: depth + 1,
        entries: childEntries
      })
    }
  }

  return `${parts.length}\0${parts.join('\0')}`
}

async function computeMiseConfigStamp(env: Record<string, string>): Promise<string> {
  const read = (key: string) => readEnvironmentVariable(env, key)
  const home = read('HOME') || read('USERPROFILE') || homedir()
  const configDir =
    read('MISE_CONFIG_DIR') || join(read('XDG_CONFIG_HOME') || join(home, '.config'), 'mise')
  const envNames = (read('MISE_ENV') ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  const paths = [
    read('MISE_GLOBAL_CONFIG_FILE'),
    join(configDir, 'config.toml'),
    join(configDir, 'config.local.toml'),
    ...envNames.map((name) => join(configDir, `config.${name}.toml`)),
    join(home, 'mise.toml'),
    join(home, 'mise.local.toml'),
    join(home, '.mise.toml'),
    join(home, '.tool-versions')
  ].filter((p): p is string => Boolean(p))
  const confDirs: string[] = []
  const seenConfDirs = new Set<string>()
  for (const candidate of [
    join(configDir, 'conf.d'),
    join(home, '.config', 'mise', 'conf.d'),
    join(home, '.mise', 'conf.d'),
    join(home, 'mise', 'conf.d')
  ]) {
    const norm = normalizeRuntimePathForComparison(candidate)
    if (!seenConfDirs.has(norm)) {
      seenConfDirs.add(norm)
      confDirs.push(candidate)
    }
  }
  const [fileStamps, confDStamps] = await Promise.all([
    Promise.all(paths.map((p) => statStamp(p))),
    Promise.all(confDirs.map((d) => confDirStamp(d)))
  ])
  return [...fileStamps, ...confDStamps].join('\0')
}

export function miseConfigStamp(env: Record<string, string>, envKey: string): Promise<string> {
  const existing = inFlightConfigStamps.get(envKey)
  if (existing) {
    return existing
  }
  const pending = computeMiseConfigStamp(env).finally(() => {
    if (inFlightConfigStamps.get(envKey) === pending) {
      inFlightConfigStamps.delete(envKey)
    }
  })
  inFlightConfigStamps.set(envKey, pending)
  return pending
}

// Tracks target existence, symlink target, and its tool versions folder (sibling version dirs on upgrade).
export async function shimTargetStamp(target: string): Promise<string | null> {
  const resolved = await realpath(target).catch(() => null)
  if (!resolved) {
    return null
  }
  // Prefer unresolved target so `installs/<tool>/<ver>` symlinks into `http-tarballs/<hash>` watch `installs/<tool>`.
  const versionsDir = TOOL_VERSIONS_DIR.exec(target)?.[1] ?? TOOL_VERSIONS_DIR.exec(resolved)?.[1]
  const [targetStamp, dirStamp] = await Promise.all([
    statStamp(resolved),
    versionsDir ? statStamp(versionsDir) : Promise.resolve('')
  ])
  return targetStamp ? `${resolved}\0${targetStamp}\0${dirStamp}` : null
}

function parentComparisonPath(value: string): string | null {
  if (value === '/' || /^[a-z]:\/$/i.test(value)) {
    return null
  }
  const slash = value.lastIndexOf('/')
  if (slash === -1) {
    return null
  }
  if (slash === 0) {
    return '/'
  }
  if (value.startsWith('//') && slash === 1) {
    return null
  }
  const prefix = value.slice(0, slash)
  return /^[a-z]:$/i.test(prefix) ? `${prefix}/` : prefix
}

export function lookupMiseOwner<T>(inventory: ReadonlyMap<string, T>, realPath: string): T | null {
  let current: string | null = normalizeRuntimePathForComparison(realPath)
  while (current) {
    const owner = inventory.get(current)
    if (owner) {
      return owner
    }
    current = parentComparisonPath(current)
  }
  return null
}
