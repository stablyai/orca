import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { CLAUDE_ORCA_THEME_SETTING } from '../../../claude/theme-sync/claude-code-theme-setting'
import { readClaudeProfileObject, type ClaudeProfileRead } from '../claude-profile-paths'
import { lstatIfPresent } from './claude-profile-prompt-history'
import {
  ClaudeProfileSurfaceError,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'

/** The System default's settings.json, read once per pass and applied to each account folder. */
export type ClaudeProfileSettingsSource = {
  input: ClaudeProfileRead<Record<string, unknown>>
  /**
   * The System default's theme before Orca's theme sync replaced it: null when it had none,
   * undefined when unknown. Only consulted while the System default holds Orca's theme.
   */
  themeBeforeOrca?: string | null
}

// Digests, not values, so proxy keys in settings are not stored a second time.
/** Where an account folder's settings.json syncs from, and the record of its last sync. */
export function claudeProfileSettingsPaths(
  profileHome: string,
  defaultHome: string
): [source: string, target: string, record: string] {
  return [
    join(defaultHome, 'settings.json'),
    join(profileHome, 'settings.json'),
    // Beside the setup marker, outside the folder Claude reads.
    join(dirname(profileHome), 'settings-sync.json')
  ]
}

function digestSettings(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      createHash('sha256').update(JSON.stringify(entry)).digest('hex')
    ])
  )
}

/**
 * Orca's theme sync sets each folder's theme itself and keeps an account's own pick, so its
 * `custom:orca` in the System default is not a user edit to copy over that pick. Propagation then
 * uses the theme it replaced, or, when that is unknown, leaves the key as the last sync left it.
 */
function withoutOrcaTheme(
  defaults: Record<string, unknown>,
  source: ClaudeProfileSettingsSource,
  current: ClaudeProfileRead<Record<string, unknown>>
): { effective: Record<string, unknown>; holdTheme: boolean } {
  const accountTheme = current.kind === 'present' ? current.value.theme : CLAUDE_ORCA_THEME_SETTING
  if (defaults.theme !== CLAUDE_ORCA_THEME_SETTING || accountTheme === CLAUDE_ORCA_THEME_SETTING) {
    return { effective: defaults, holdTheme: false }
  }
  if (source.themeBeforeOrca === undefined) {
    return { effective: defaults, holdTheme: true }
  }
  const { theme: _orcaTheme, ...rest } = defaults
  return {
    effective: source.themeBeforeOrca === null ? rest : { ...rest, theme: source.themeBeforeOrca },
    holdTheme: false
  }
}

/**
 * Apply each top-level key the default home changed since the last sync, and keep the rest of
 * the profile copy so settings Claude saves there itself, like `/model`, survive the next launch.
 */
export function syncClaudeProfileSettings(
  sourceOrPath: string | ClaudeProfileSettingsSource,
  target: string,
  record: string
): ClaudeProfileSurfaceOutcome {
  // A linked copy belongs to the user; replacing or writing through it would edit their file.
  if (lstatIfPresent(target)?.isSymbolicLink()) {
    return 'user-owned'
  }
  const source =
    typeof sourceOrPath === 'string'
      ? { input: readClaudeProfileObject(sourceOrPath) }
      : sourceOrPath
  const input = source.input
  if (input.kind === 'unavailable') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
  }
  const defaults = input.kind === 'present' ? input.value : {}
  const current = readClaudeProfileObject(target)
  // Replace a copy that does not parse, but never one that could not be read.
  if (current.kind === 'unavailable' && !(current.error instanceof SyntaxError)) {
    throw new ClaudeProfileSurfaceError('unreadable', 'Profile Claude settings are unreadable')
  }
  const lastSync = readClaudeProfileObject(record)
  const last = lastSync.kind === 'present' ? lastSync.value : null
  const { effective, holdTheme } = withoutOrcaTheme(defaults, source, current)
  const digests = digestSettings(effective)
  if (holdTheme) {
    if (typeof last?.theme === 'string') {
      digests.theme = last.theme
    } else {
      delete digests.theme
    }
  }
  // Without a record the default home wins whole, as every sync did before records.
  let settings = { ...effective }
  if (holdTheme && current.kind === 'present') {
    delete settings.theme
    if (Object.hasOwn(current.value, 'theme')) {
      settings.theme = current.value.theme
    }
  }
  if (current.kind === 'present' && last) {
    settings = { ...current.value }
    for (const key of new Set([...Object.keys(digests), ...Object.keys(last)])) {
      if (last[key] === digests[key] || (key === 'theme' && holdTheme)) {
        continue
      }
      if (Object.hasOwn(effective, key)) {
        settings[key] = effective[key]
      } else {
        delete settings[key]
      }
    }
  }
  const unchanged =
    current.kind === 'present'
      ? JSON.stringify(settings) === JSON.stringify(current.value)
      : current.kind === 'absent' && input.kind === 'absent'
  let outcome: ClaudeProfileSurfaceOutcome = 'unchanged'
  if (!unchanged) {
    // Keep the account copy's own mode: it can hold API keys the account saved there.
    const existing = statSync(target, { throwIfNoEntry: false })
    writeFileAtomically(target, `${JSON.stringify(settings, null, 2)}\n`, {
      mode: existing ? existing.mode & 0o777 : 0o600
    })
    outcome = 'synced'
  }
  if (JSON.stringify(digests) !== JSON.stringify(last)) {
    writeFileAtomically(record, `${JSON.stringify(digests)}\n`, { mode: 0o600 })
  }
  return outcome
}
