import { execFile } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  loadWindowsNativeRegistry,
  type WindowsNativeRegistryModule
} from '../../windows/windows-native-registry'
import {
  CLAUDE_MANAGED_REFUSAL_TTL_MS,
  claudeCliFlagSupport
} from '../cli-capabilities/claude-cli-flag-support'
import { defaultClaudeConfigDir } from '../structured/launch/claude-config-dir-pin'
import { claudeManagedSettingsDir, claudeManagedSettingsFile } from './claude-managed-settings-file'

const execFileAsync = promisify(execFile)

const MAX_POLICY_FILE_BYTES = 4 * 1024 * 1024
const MACOS_PLIST_DOMAIN = 'com.anthropic.claudecode.plist'
const MACOS_PLUTIL_TIMEOUT_MS = 1_500
const WINDOWS_POLICY_KEY = 'SOFTWARE\\Policies\\ClaudeCode'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Strict boolean match only: `disableSideloadFlags === true` (top-level or nested under `settings`). */
export function parseClaudeSideloadPolicyObject(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false
  }
  if (value.disableSideloadFlags === true) {
    return true
  }
  return isPlainObject(value.settings) && value.settings.disableSideloadFlags === true
}

function parseClaudeSideloadPolicyJson(raw: string): boolean {
  try {
    return parseClaudeSideloadPolicyObject(JSON.parse(raw))
  } catch {
    return false
  }
}

async function readJsonPolicyFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath)
    if (!info.isFile() || info.size > MAX_POLICY_FILE_BYTES) {
      return false
    }
    const raw = await readFile(filePath, 'utf8')
    return parseClaudeSideloadPolicyJson(raw)
  } catch {
    return false
  }
}

async function readManagedDropInDir(dropInDir: string): Promise<boolean> {
  let entries: string[]
  try {
    entries = (await readdir(dropInDir)).filter((name) => name.endsWith('.json')).sort()
  } catch {
    return false
  }
  const results = await Promise.all(
    entries.map((name) => readJsonPolicyFile(join(dropInDir, name)))
  )
  return results.some(Boolean)
}

async function readMacOsPlistFile(plistPath: string): Promise<boolean> {
  try {
    const info = await stat(plistPath)
    if (!info.isFile() || info.size > MAX_POLICY_FILE_BYTES) {
      return false
    }
    const { stdout } = await execFileAsync('plutil', ['-convert', 'json', '-o', '-', plistPath], {
      timeout: MACOS_PLUTIL_TIMEOUT_MS,
      maxBuffer: MAX_POLICY_FILE_BYTES,
      encoding: 'utf8'
    })
    return parseClaudeSideloadPolicyJson(stdout)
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
  const results = await Promise.all(candidates.map((candidate) => readMacOsPlistFile(candidate)))
  return results.some(Boolean)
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
      const settingsRaw = values?.Settings?.value
      if (typeof settingsRaw === 'string' && parseClaudeSideloadPolicyJson(settingsRaw)) {
        return true
      }
    } catch {
      // Fail-safe on unreadable registry hive.
    }
  }
  return false
}

export type ClaudeSideloadPolicyReaderDeps = {
  platform?: NodeJS.Platform
  now?: () => number
  macOsCacheTtlMs?: number
  readMacOsManagedPreferences?: () => Promise<boolean>
  loadWindowsRegistry?: () => WindowsNativeRegistryModule
  hasRuntimeRefusal?: (configDir: string) => boolean
}

export type ClaudeSideloadPolicyQuery = {
  configDir?: string
  env?: NodeJS.ProcessEnv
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
  const readMacOs = deps.readMacOsManagedPreferences ?? readDefaultMacOsManagedPreferences
  const loadRegistry = deps.loadWindowsRegistry ?? loadWindowsNativeRegistry
  const hasRuntimeRefusal =
    deps.hasRuntimeRefusal ??
    ((configDir) => claudeCliFlagSupport.hasManagedSideloadRefusal(configDir))

  let macOsCache: { value: boolean; expiresAt: number } | undefined
  let macOsInFlight: Promise<boolean> | undefined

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

  return {
    isRefused: async (query = {}) => {
      const env = query.env ?? process.env
      const configDir = query.configDir?.trim() || defaultClaudeConfigDir(env, platform)

      if (hasRuntimeRefusal(configDir)) {
        return true
      }

      const managedFile = claudeManagedSettingsFile(env, platform)
      const managedDropInDir = join(claudeManagedSettingsDir(env, platform), 'managed-settings.d')
      const remoteFile = join(configDir, 'remote-settings.json')

      const [managedBlocked, dropInBlocked, remoteBlocked] = await Promise.all([
        readJsonPolicyFile(managedFile),
        readManagedDropInDir(managedDropInDir),
        readJsonPolicyFile(remoteFile)
      ])
      if (managedBlocked || dropInBlocked || remoteBlocked) {
        return true
      }

      if (platform === 'darwin') {
        return readMacOsMemoized()
      }
      if (platform === 'win32') {
        return readWindowsRegistryPolicy(loadRegistry)
      }
      return false
    }
  }
}

export const claudeSideloadPolicyReader = createClaudeSideloadPolicyReader()

export function isClaudeSideloadingRefused(query?: ClaudeSideloadPolicyQuery): Promise<boolean> {
  return claudeSideloadPolicyReader.isRefused(query)
}
