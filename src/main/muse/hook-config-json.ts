import { readFileSync } from 'node:fs'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { editJsoncPath } from '../../shared/json/jsonc-edit'
import { withoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  readCrashNulFilledHookConfigBackup,
  toHookConfigSource
} from '../agent-hooks/installation/configuration/crash-nul-filled-hook-config-backup'

// Muse strips nonstandard environment variables from managed hooks unless allowlisted.
export const MUSE_MANAGED_HOOK_ENV_VARS = [
  'ORCA_AGENT_HOOK_PORT',
  'ORCA_AGENT_HOOK_TOKEN',
  'ORCA_AGENT_HOOK_ENV',
  'ORCA_AGENT_HOOK_VERSION',
  'ORCA_AGENT_HOOK_TRANSPORT',
  'ORCA_AGENT_HOOK_ENDPOINT',
  'ORCA_PANE_KEY',
  'ORCA_TAB_ID',
  'ORCA_WORKTREE_ID',
  'ORCA_AGENT_LAUNCH_TOKEN',
  // Windows cmd AutoRun may need USERPROFILE or every hook exits 1.
  'USERPROFILE'
] as const

export function hasOrcaEnvVars(config: Record<string, unknown>): boolean {
  const names: readonly unknown[] = MUSE_MANAGED_HOOK_ENV_VARS
  const listed = config.managed_hooks_env_vars
  return Array.isArray(listed) && listed.some((name) => names.includes(name))
}

export type MuseSettingsSource = {
  text: string | null
  config: Record<string, unknown>
}

export function parseMuseSettingsText(
  text: string,
  diagnosticName: string,
  errors: ParseError[] = []
): Record<string, unknown> | null {
  const parsed = parseJsonc(withoutByteOrderMark(text), errors)
  if (errors.length > 0) {
    console.warn(
      `Could not parse ${diagnosticName}: ${errors.map((e) => `offset ${e.offset} length ${e.length}`).join(', ')}`
    )
    return null
  }
  if (parsed === undefined) {
    return {}
  }
  return isPlainObject(parsed) ? parsed : null
}

export function readMuseSettingsSource(
  configPath: string,
  errors?: ParseError[]
): MuseSettingsSource | null {
  let text: string
  try {
    text = readFileSync(configPath, 'utf-8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? { text: null, config: {} } : null
  }
  return (
    readCrashNulFilledHookConfigBackup(configPath, text, (backupText) =>
      parseMuseSettingsText(backupText, 'Muse settings.json.bak')
    ) ?? toHookConfigSource(text, parseMuseSettingsText(text, 'Muse settings.json', errors))
  )
}

export function serializeMuseSettings(
  originalText: string | null,
  managedHooksPath: string | undefined
): string {
  if (originalText === null) {
    // Muse rejects new settings without schema_version: 1.
    const config: Record<string, unknown> = { schema_version: 1 }
    if (managedHooksPath !== undefined) {
      config.managed_hooks_path = managedHooksPath
      config.managed_hooks_env_vars = MUSE_MANAGED_HOOK_ENV_VARS
    }
    return `${JSON.stringify(config, null, 2)}\n`
  }
  let text = originalText
  const parsed = parseMuseSettingsText(originalText, 'Muse settings.json')
  if (parsed?.schema_version === undefined) {
    text = editJsoncPath(text, ['schema_version'], 1)
  }
  const current = parseMuseSettingsText(text, 'Muse settings.json')
  if (current?.managed_hooks_path !== managedHooksPath) {
    text = editJsoncPath(text, ['managed_hooks_path'], managedHooksPath)
  }
  const existing = current?.managed_hooks_env_vars
  const listed = Array.isArray(existing) ? existing : []
  const orcaNames: readonly string[] = MUSE_MANAGED_HOOK_ENV_VARS
  // Removal keeps only names the user added; an emptied list goes with Orca's pointer.
  const nextNames =
    managedHooksPath !== undefined
      ? [
          ...new Set([
            ...listed.filter((value): value is string => typeof value === 'string'),
            ...MUSE_MANAGED_HOOK_ENV_VARS
          ])
        ]
      : listed.filter((value) => typeof value !== 'string' || !orcaNames.includes(value))
  const nextValue = managedHooksPath === undefined && nextNames.length === 0 ? undefined : nextNames
  if (
    (managedHooksPath !== undefined || Array.isArray(existing)) &&
    JSON.stringify(existing) !== JSON.stringify(nextValue)
  ) {
    text = editJsoncPath(text, ['managed_hooks_env_vars'], nextValue)
  }
  return text
}
