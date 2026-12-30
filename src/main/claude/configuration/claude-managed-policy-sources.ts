import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { loadWindowsNativeRegistry } from '../../windows/windows-native-registry'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { claudeManagedSettingsDir, claudeManagedSettingsFile } from './claude-managed-settings-file'
import {
  claudeMacOsPolicyPlists,
  MAX_CLAUDE_POLICY_BYTES,
  readClaudeMacOsPolicyPlist,
  readClaudeWindowsPolicyValues
} from './claude-os-policy-settings'

type SettingsTest = (json: string) => boolean

async function absentAsNull<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** A Claude settings file's text; null when absent. Throws when it exists but cannot be read. */
export async function readClaudeSettingsText(file: string): Promise<string | null> {
  if (
    process.platform === 'win32' &&
    (parseWslUncPath(file) || (await blockedWslDistroForPath(file)))
  ) {
    throw new Error(`Claude settings are inside WSL: ${file}`)
  }
  const info = await absentAsNull(stat(file))
  if (info && (!info.isFile() || info.size > MAX_CLAUDE_POLICY_BYTES)) {
    throw new Error(`Unreadable Claude settings: ${file}`)
  }
  return info && absentAsNull(readFile(file, 'utf8'))
}

export async function claudeSettingsFileMatches(
  file: string,
  matches: SettingsTest
): Promise<boolean> {
  const text = await readClaudeSettingsText(file)
  return text !== null && matches(text)
}

async function managedFilesMatch(matches: SettingsTest, env: NodeJS.ProcessEnv): Promise<boolean> {
  const dropInDir = join(claudeManagedSettingsDir(env), 'managed-settings.d')
  const dropIns = (await absentAsNull(readdir(dropInDir))) ?? []
  const files = dropIns
    .filter((name) => name.endsWith('.json'))
    .map((name) => join(dropInDir, name))
  const matched = await Promise.all(
    [claudeManagedSettingsFile(env), ...files].map((file) =>
      claudeSettingsFileMatches(file, matches)
    )
  )
  return matched.includes(true)
}

async function osPolicyMatches(matches: SettingsTest): Promise<boolean> {
  if (process.platform === 'darwin') {
    const profiles = await Promise.all(claudeMacOsPolicyPlists().map(readClaudeMacOsPolicyPlist))
    return profiles.some((json) => json !== null && matches(json))
  }
  if (process.platform !== 'win32') {
    return false
  }
  const registry = loadWindowsNativeRegistry()
  return [registry.HK.LM, registry.HK.CU]
    .flatMap((root) => readClaudeWindowsPolicyValues(registry, root))
    .some((value) => matches(z.string().parse(value)))
}

/** Whether any administrator source on this machine matches. Throws when one cannot be read. */
export async function claudeManagedPolicyMatches(
  matches: SettingsTest,
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  const matched = await Promise.all([managedFilesMatch(matches, env), osPolicyMatches(matches)])
  return matched.includes(true)
}
