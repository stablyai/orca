import { readdir, readFile, stat } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import {
  loadWindowsNativeRegistry,
  type WindowsNativeRegistryModule
} from '../../windows/windows-native-registry'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  CLAUDE_MANAGED_REFUSAL_TTL_MS,
  claudeCliFlagSupport
} from '../cli-capabilities/claude-cli-flag-support'
import { defaultClaudeConfigDir } from '../structured/launch/claude-config-dir-pin'
import { claudeManagedSettingsDir, claudeManagedSettingsFile } from './claude-managed-settings-file'

const MAX_POLICY_FILE_BYTES = 4 * 1024 * 1024
const MAX_DROP_IN_FILES = 64
const MAX_FILE_CACHE_ENTRIES = 64
const LOOKUP_DEADLINE_MS = 1_500
const MACOS_PLIST_DOMAIN = 'com.anthropic.claudecode.plist'
const MACOS_PLUTIL_TIMEOUT_MS = 1_500
const WINDOWS_POLICY_KEY = 'SOFTWARE\\Policies\\ClaudeCode'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Strict boolean parse: returns `true`/`false` only when explicit boolean, else `undefined`. */
export function parseClaudeSideloadPolicyValue(value: unknown): boolean | undefined {
  if (!isPlainObject(value)) {
    return undefined
  }
  if (typeof value.disableSideloadFlags === 'boolean') {
    return value.disableSideloadFlags
  }
  if (isPlainObject(value.settings) && typeof value.settings.disableSideloadFlags === 'boolean') {
    return value.settings.disableSideloadFlags
  }
  return undefined
}

/** Strict boolean match only: `disableSideloadFlags === true` (top-level or nested under `settings`). */
export function parseClaudeSideloadPolicyObject(value: unknown): boolean {
  return parseClaudeSideloadPolicyValue(value) === true
}

function parseClaudeSideloadPolicyJson(raw: string): boolean | undefined {
  try {
    return parseClaudeSideloadPolicyValue(parseJsonWithoutByteOrderMark(raw))
  } catch {
    return undefined
  }
}

async function readMacOsPlistFile(plistPath: string): Promise<boolean> {
  try {
    const info = await stat(plistPath)
    if (!info.isFile() || info.size > MAX_POLICY_FILE_BYTES) {
      return false
    }
    const result = await runProcess({
      program: 'plutil',
      args: ['-convert', 'json', '-o', '-', plistPath],
      timeoutMs: MACOS_PLUTIL_TIMEOUT_MS,
      maxOutputBytes: MAX_POLICY_FILE_BYTES
    })
    return (
      result.code === 0 &&
      !result.timedOut &&
      !result.outputTruncated &&
      parseClaudeSideloadPolicyJson(result.stdout) === true
    )
  } catch {
    return false
  }
}

async function readDefaultMacOsManagedPreferences(): Promise<boolean> {
  const candidates = [`/Library/Managed Preferences/${MACOS_PLIST_DOMAIN}`]
  try {
    const username = userInfo().username
    if (username) {
      candidates.unshift(`/Library/Managed Preferences/${username}/${MACOS_PLIST_DOMAIN}`)
    }
  } catch {
    // Ignore when OS user info is unavailable.
  }
  return anyTrue(candidates.map((candidate) => readMacOsPlistFile(candidate)))
}

function readWindowsRegistryPolicy(loadRegistry: () => WindowsNativeRegistryModule): boolean {
  let registry: WindowsNativeRegistryModule
  try {
    registry = loadRegistry()
  } catch {
    return false
  }
  for (const root of [registry.HK.LM, registry.HK.CU]) {
    try {
      const values = registry.getRegistryKey(root, WINDOWS_POLICY_KEY)
      if (!values) {
        continue
      }
      for (const [name, entry] of Object.entries(values)) {
        if (
          name.toLowerCase() === 'settings' &&
          typeof entry?.value === 'string' &&
          parseClaudeSideloadPolicyJson(entry.value) === true
        ) {
          return true
        }
      }
    } catch {
      // Fail-safe on unreadable registry hive.
    }
  }
  return false
}

function anyTrue(checks: readonly Promise<boolean>[]): Promise<boolean> {
  if (checks.length === 0) {
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    let remaining = checks.length
    let settled = false
    const finish = (value: boolean) => {
      if (!settled && (value || --remaining === 0)) {
        settled = true
        resolve(value)
      }
    }
    for (const check of checks) {
      void check.then(finish, () => finish(false))
    }
  })
}

export type ClaudeSideloadPolicyReaderDeps = {
  platform?: NodeJS.Platform
  now?: () => number
  macOsCacheTtlMs?: number
  lookupDeadlineMs?: number
  readTextFile?: (filePath: string) => Promise<string>
  readMacOsManagedPreferences?: () => Promise<boolean>
  loadWindowsRegistry?: () => WindowsNativeRegistryModule
  hasRuntimeRefusal?: (configDir: string) => boolean
}

export type ClaudeSideloadPolicyQuery = {
  configDir?: string
  env?: NodeJS.ProcessEnv
  /** Skip user-account sources (`remote-settings.json` and runtime refusals), e.g. for WSL spawns. */
  machineOnly?: boolean
}

export type ClaudeSideloadPolicyReader = {
  isRefused: (query?: ClaudeSideloadPolicyQuery) => Promise<boolean>
}

export function createClaudeSideloadPolicyReader(
  deps: ClaudeSideloadPolicyReaderDeps = {}
): ClaudeSideloadPolicyReader {
  const platform = deps.platform ?? process.platform
  const now = deps.now ?? (() => Date.now())
  const macOsCacheTtlMs = deps.macOsCacheTtlMs ?? CLAUDE_MANAGED_REFUSAL_TTL_MS
  const lookupDeadlineMs = deps.lookupDeadlineMs ?? LOOKUP_DEADLINE_MS
  const readTextFile = deps.readTextFile ?? ((filePath: string) => readFile(filePath, 'utf8'))
  const readMacOs = deps.readMacOsManagedPreferences ?? readDefaultMacOsManagedPreferences
  const loadRegistry = deps.loadWindowsRegistry ?? loadWindowsNativeRegistry
  const hasRuntimeRefusal =
    deps.hasRuntimeRefusal ??
    ((configDir) => claudeCliFlagSupport.hasManagedSideloadRefusal(configDir))

  const fileCache = new Map<string, { fingerprint: string; value: boolean | undefined }>()
  let macOsCache: { value: boolean; expiresAt: number } | undefined
  let macOsInFlight: Promise<boolean> | undefined

  const isWslBlockedPath = async (filePath: string): Promise<boolean> => {
    if (platform === 'win32' && parseWslUncPath(filePath) !== null) {
      return true
    }
    return process.platform === 'win32' && (await blockedWslDistroForPath(filePath)) !== null
  }

  const readJsonPolicyFile = async (filePath: string): Promise<boolean | undefined> => {
    if (await isWslBlockedPath(filePath)) {
      return undefined
    }
    try {
      const info = await stat(filePath)
      if (!info.isFile() || info.size > MAX_POLICY_FILE_BYTES) {
        fileCache.delete(filePath)
        return undefined
      }
      const fingerprint = `${info.mtimeMs}:${info.size}`
      const cached = fileCache.get(filePath)
      if (cached && cached.fingerprint === fingerprint) {
        fileCache.delete(filePath)
        fileCache.set(filePath, cached)
        return cached.value
      }
      const value = parseClaudeSideloadPolicyJson(await readTextFile(filePath))
      fileCache.delete(filePath)
      fileCache.set(filePath, { fingerprint, value })
      if (fileCache.size > MAX_FILE_CACHE_ENTRIES) {
        const oldest = fileCache.keys().next().value
        if (oldest !== undefined) {
          fileCache.delete(oldest)
        }
      }
      return value
    } catch {
      fileCache.delete(filePath)
      return undefined
    }
  }

  const readManagedFilesPolicy = async (
    managedFile: string,
    dropInDir: string
  ): Promise<boolean> => {
    if (!(await isWslBlockedPath(dropInDir))) {
      let entries: string[] = []
      try {
        entries = (await readdir(dropInDir))
          .filter((name) => name.endsWith('.json'))
          .sort()
          .toReversed()
          .slice(0, MAX_DROP_IN_FILES)
      } catch {
        // Missing or unreadable drop-in dir falls through to managed-settings.json.
      }
      // Reverse sequential scan: highest-precedence explicit boolean wins, bounded at 64 reads.
      const dropInValue = await entries.reduce<Promise<boolean | undefined>>(
        async (previous, name) => {
          const decided = await previous
          if (decided !== undefined) {
            return decided
          }
          return readJsonPolicyFile(join(dropInDir, name))
        },
        Promise.resolve(undefined)
      )
      if (dropInValue !== undefined) {
        return dropInValue
      }
    }
    return (await readJsonPolicyFile(managedFile)) === true
  }

  const readMacOsMemoized = (): Promise<boolean> => {
    const timestamp = now()
    if (macOsCache && timestamp < macOsCache.expiresAt) {
      return Promise.resolve(macOsCache.value)
    }
    if (macOsInFlight) {
      return macOsInFlight
    }
    const pending = readMacOs()
      .catch(() => false)
      .then((value) => {
        macOsCache = { value, expiresAt: now() + macOsCacheTtlMs }
        return value
      })
      .finally(() => {
        if (macOsInFlight === pending) {
          macOsInFlight = undefined
        }
      })
    macOsInFlight = pending
    return pending
  }

  const lookupRefused = async (query: ClaudeSideloadPolicyQuery): Promise<boolean> => {
    const env = query.env ?? process.env
    const configDir = query.configDir?.trim() || defaultClaudeConfigDir(env, platform)

    if (!query.machineOnly && hasRuntimeRefusal(configDir)) {
      return true
    }
    if (platform === 'win32' && readWindowsRegistryPolicy(loadRegistry)) {
      return true
    }

    const managedFile = claudeManagedSettingsFile(env, platform)
    const managedDropInDir = join(claudeManagedSettingsDir(env, platform), 'managed-settings.d')
    const checks: Promise<boolean>[] = [readManagedFilesPolicy(managedFile, managedDropInDir)]
    if (!query.machineOnly) {
      checks.push(
        readJsonPolicyFile(join(configDir, 'remote-settings.json')).then((v) => v === true)
      )
    }
    if (platform === 'darwin') {
      checks.push(readMacOsMemoized())
    }
    return anyTrue(checks)
  }

  return {
    isRefused: (query = {}) => withTimeout(lookupRefused(query), lookupDeadlineMs, false)
  }
}

export const claudeSideloadPolicyReader = createClaudeSideloadPolicyReader()

export function isClaudeSideloadingRefused(query?: ClaudeSideloadPolicyQuery): Promise<boolean> {
  return claudeSideloadPolicyReader.isRefused(query)
}
