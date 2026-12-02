import {
  isWindowsAbsolutePathLike,
  msysDrivePathToWindows,
  normalizeRuntimePathSeparators
} from '../../../shared/file-access/cross-platform-path'
import { getCachedWslDistros } from '../../wsl/discovery/distro-catalog'
import { wslDistroHolderKey } from '../../wsl/discovery/wsl-distro-holder-record'

export const LOCAL_CLAUDE_REFUSAL_HOST_KEY = 'local'
const MAX_ENTRIES = 64
const DEFAULT_TTL_MS = 5 * 60 * 1_000

type Entry = { state: 'refused' | 'allowed'; expiresAt: number; hostKey: string; folder: string }

export function resolveClaudeRefusalHostKey(options?: {
  isWsl?: boolean
  wslDistro?: string | null
}): string {
  if (!options?.isWsl) {
    return LOCAL_CLAUDE_REFUSAL_HOST_KEY
  }
  const distro = options.wslDistro?.trim() || getCachedWslDistros()?.[0]?.trim() || ''
  return distro ? `wsl:${wslDistroHolderKey(distro)}` : 'wsl:default'
}

function normalizeFolder(folder: string, hostKey: string, platform: NodeJS.Platform) {
  const trimmed = folder.trim()
  if (!trimmed) {
    return null
  }
  const isWin =
    (hostKey === LOCAL_CLAUDE_REFUSAL_HOST_KEY && platform === 'win32') ||
    isWindowsAbsolutePathLike(trimmed)
  let normalized = normalizeRuntimePathSeparators(isWin ? msysDrivePathToWindows(trimmed) : trimmed)
  if (normalized.length > 1 && !/^[A-Za-z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, '')
  }
  return { key: isWin ? normalized.toLowerCase() : normalized, display: normalized }
}

export function createClaudeAccountRefusalStore(deps?: {
  now?: () => number
  ttlMs?: number
  platform?: NodeJS.Platform
}) {
  const now = deps?.now ?? (() => Date.now())
  const defaultTtlMs = deps?.ttlMs ?? DEFAULT_TTL_MS
  const platform = deps?.platform ?? process.platform
  const entries = new Map<string, Entry>()

  const resolveKey = (hostKey: string, folder: string) => {
    const host = hostKey.trim().toLowerCase()
    const norm = normalizeFolder(folder, host, platform)
    return host && norm ? { mapKey: `${host}\n${norm.key}`, host, display: norm.display } : null
  }

  const write = (
    hostKey: string,
    folder: string,
    state: 'refused' | 'allowed',
    ttlMs = defaultTtlMs
  ) => {
    const k = resolveKey(hostKey, folder)
    if (!k) {
      return
    }
    entries.delete(k.mapKey)
    entries.set(k.mapKey, { state, expiresAt: now() + ttlMs, hostKey: k.host, folder: k.display })
    for (const oldest of entries.keys()) {
      if (entries.size <= MAX_ENTRIES) {
        break
      }
      entries.delete(oldest)
    }
  }

  return {
    recordAccountPluginRefusal: (hostKey: string, folder: string, ttlMs?: number) =>
      write(hostKey, folder, 'refused', ttlMs),
    recordAccountPluginAllowed: (hostKey: string, folder: string, ttlMs?: number) =>
      write(hostKey, folder, 'allowed', ttlMs),
    isAccountPluginRefused: (hostKey: string, folder: string) => {
      const k = resolveKey(hostKey, folder)
      const entry = k ? entries.get(k.mapKey) : undefined
      if (!entry) {
        return false
      }
      if (now() >= entry.expiresAt) {
        entries.delete(k!.mapKey)
        return false
      }
      entries.delete(k!.mapKey)
      entries.set(k!.mapKey, entry)
      return entry.state === 'refused'
    },
    getRefusedConfigDirsForHost: (hostKey: string) => {
      const host = hostKey.trim().toLowerCase()
      if (!host) {
        return []
      }
      const t = now()
      const dirs: string[] = []
      for (const [key, entry] of entries) {
        if (t >= entry.expiresAt) {
          entries.delete(key)
        } else if (entry.hostKey === host && entry.state === 'refused') {
          dirs.push(entry.folder)
        }
      }
      return dirs
    },
    forgetAccountPluginRefusal: (hostKey: string, folder: string) => {
      const k = resolveKey(hostKey, folder)
      if (k) {
        entries.delete(k.mapKey)
      }
    }
  }
}

const defaultStore = createClaudeAccountRefusalStore()
export const recordAccountPluginRefusal = defaultStore.recordAccountPluginRefusal
export const recordAccountPluginAllowed = defaultStore.recordAccountPluginAllowed
export const isAccountPluginRefused = defaultStore.isAccountPluginRefused
export const getRefusedConfigDirsForHost = defaultStore.getRefusedConfigDirsForHost
export const forgetAccountPluginRefusal = defaultStore.forgetAccountPluginRefusal
