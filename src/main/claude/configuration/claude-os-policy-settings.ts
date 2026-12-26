import { stat } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { runProcess } from '@orca/process-host'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { WindowsNativeRegistryModule } from '../../windows/windows-native-registry'

export const MAX_CLAUDE_POLICY_BYTES = 4 * 1024 * 1024
const MACOS_PLIST_DOMAIN = 'com.anthropic.claudecode.plist'
const MACOS_PLUTIL_TIMEOUT_MS = 1_500
const WINDOWS_POLICY_KEY = 'SOFTWARE\\Policies\\ClaudeCode'

const convertedPlists = new Map<string, { fingerprint: string; json: string }>()

export function claudeMacOsPolicyPlists(): string[] {
  const candidates = [`/Library/Managed Preferences/${MACOS_PLIST_DOMAIN}`]
  try {
    const username = userInfo().username
    if (username) {
      candidates.unshift(`/Library/Managed Preferences/${username}/${MACOS_PLIST_DOMAIN}`)
    }
  } catch {
    // Ignore when OS user info is unavailable.
  }
  return candidates
}

/** The profile's settings as JSON text; null when absent. Throws when it exists but cannot be read. */
export async function readClaudeMacOsPolicyPlist(plistPath: string): Promise<string | null> {
  const info = await stat(plistPath).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (!info) {
    return null
  }
  if (!info.isFile() || info.size > MAX_CLAUDE_POLICY_BYTES) {
    throw new Error(`Unreadable Claude policy profile: ${plistPath}`)
  }
  const fingerprint = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
  const converted = convertedPlists.get(plistPath)
  if (converted?.fingerprint === fingerprint) {
    return converted.json
  }
  const result = await runProcess({
    program: 'plutil',
    args: ['-convert', 'json', '-o', '-', plistPath],
    timeoutMs: MACOS_PLUTIL_TIMEOUT_MS,
    maxOutputBytes: MAX_CLAUDE_POLICY_BYTES
  })
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    throw new Error(`Unreadable Claude policy profile: ${plistPath}`)
  }
  convertedPlists.set(plistPath, { fingerprint, json: result.stdout })
  return result.stdout
}

/** The `Settings` policy values under one registry hive; throws when the hive cannot be read. */
export function readClaudeWindowsPolicyValues(
  registry: WindowsNativeRegistryModule,
  root: number
): unknown[] {
  return Object.entries(registry.getRegistryKey(root, WINDOWS_POLICY_KEY) ?? {})
    .filter(([name]) => name.toLowerCase() === 'settings')
    .map(([, entry]) => entry?.value)
}
