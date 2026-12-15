import { readFileSync } from 'node:fs'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { applyEdits, modify, parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  readCrashNulFilledHookConfigBackup,
  toHookConfigSource
} from '../agent-hooks/installation/configuration/crash-nul-filled-hook-config-backup'

// Muse strips nonstandard environment variables from managed hooks unless allowlisted.
export const MUSE_MANAGED_HOOK_ENV_VARS = [
  'TOPO_AGENT_HOOK_PORT',
  'TOPO_AGENT_HOOK_TOKEN',
  'TOPO_AGENT_HOOK_ENV',
  'TOPO_AGENT_HOOK_VERSION',
  'TOPO_AGENT_HOOK_TRANSPORT',
  'TOPO_AGENT_HOOK_ENDPOINT',
  'TOPO_PANE_KEY',
  'TOPO_TAB_ID',
  'TOPO_WORKTREE_ID',
  'TOPO_AGENT_LAUNCH_TOKEN',
  // Windows cmd AutoRun may need USERPROFILE or every hook exits 1.
  'USERPROFILE'
] as const

export function hasTopoEnvVars(config: Record<string, unknown>): boolean {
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
  diagnosticName: string
): Record<string, unknown> | null {
  const errors: ParseError[] = []
  const parsed = parseJsonc(text, errors)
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

export function readMuseSettingsSource(configPath: string): MuseSettingsSource | null {
  let text: string
  try {
    text = readFileSync(configPath, 'utf-8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? { text: null, config: {} } : null
  }
  return (
    readCrashNulFilledHookConfigBackup(configPath, text, (backupText) =>
      parseMuseSettingsText(backupText, 'Muse settings.json.bak')
    ) ?? toHookConfigSource(text, parseMuseSettingsText(text, 'Muse settings.json'))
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
    text = applyEdits(
      text,
      modify(text, ['schema_version'], 1, { formattingOptions: { insertSpaces: true, tabSize: 2 } })
    )
  }
  const current = parseMuseSettingsText(text, 'Muse settings.json')
  if (current?.managed_hooks_path !== managedHooksPath) {
    text = applyEdits(
      text,
      modify(text, ['managed_hooks_path'], managedHooksPath, {
        formattingOptions: { insertSpaces: true, tabSize: 2 }
      })
    )
  }
  const existing = current?.managed_hooks_env_vars
  const listed = Array.isArray(existing) ? existing : []
  const topoNames: readonly string[] = MUSE_MANAGED_HOOK_ENV_VARS
  // Removal keeps only names the user added; an emptied list goes with Topo's pointer.
  const nextNames =
    managedHooksPath !== undefined
      ? [
          ...new Set([
            ...listed.filter((value): value is string => typeof value === 'string'),
            ...MUSE_MANAGED_HOOK_ENV_VARS
          ])
        ]
      : listed.filter((value) => typeof value !== 'string' || !topoNames.includes(value))
  const nextValue = managedHooksPath === undefined && nextNames.length === 0 ? undefined : nextNames
  if (
    (managedHooksPath !== undefined || Array.isArray(existing)) &&
    JSON.stringify(existing) !== JSON.stringify(nextValue)
  ) {
    text = applyEdits(
      text,
      modify(text, ['managed_hooks_env_vars'], nextValue, {
        formattingOptions: { insertSpaces: true, tabSize: 2 }
      })
    )
  }
  return text
}
