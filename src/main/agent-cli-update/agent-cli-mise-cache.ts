// Stamping, normalized path lookup, and stamped cache entries for mise discovery.

import { lstat, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { createAgentCliCachedLookup, type AgentCliCachedLookup } from './agent-cli-cached-lookup'

const TOOL_VERSIONS_DIR = /^(.*[/\\](?:installs[/\\][^/\\]+|http-tarballs))[/\\]/
const EXTRA_ENV_KEYS = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'HOME', 'USERPROFILE'] as const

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

export function miseEnvKey(env: Record<string, string>): string {
  const miseKeys = Object.keys(env)
    .filter((key) => key.startsWith('MISE_'))
    .sort()
  return [
    ...EXTRA_ENV_KEYS.map((key) => `${key}=${env[key] ?? ''}`),
    ...miseKeys.map((key) => `${key}=${env[key] ?? ''}`)
  ].join('\0')
}

export async function statStamp(path: string, useLstat = false): Promise<string> {
  const info = await (useLstat ? lstat(path) : stat(path)).catch(() => null)
  return info ? `${info.mtimeMs}:${info.size}:${info.ino}:${info.nlink}` : ''
}

export async function miseConfigStamp(env: Record<string, string>): Promise<string> {
  const home = env.HOME ?? env.USERPROFILE ?? homedir()
  const configDir =
    env.MISE_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'mise')
  const envNames = (env.MISE_ENV ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  const paths = [
    env.MISE_GLOBAL_CONFIG_FILE,
    join(configDir, 'config.toml'),
    join(configDir, 'config.local.toml'),
    join(configDir, 'conf.d'),
    ...envNames.map((name) => join(configDir, `config.${name}.toml`)),
    join(home, 'mise.toml'),
    join(home, 'mise.local.toml'),
    join(home, '.mise.toml'),
    join(home, '.tool-versions')
  ].filter((p): p is string => Boolean(p))
  return (await Promise.all(paths.map((p) => statStamp(p)))).join('\0')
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
