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
  /** Permission bits of the System default file; undefined when unknown. */
  mode?: number
  /**
   * The System default's theme before Orca's theme sync replaced it: null when it had none,
   * undefined when unknown. Only consulted while the System default holds Orca's theme.
   */
  themeBeforeOrca?: string | null
  /** Per-key digests of `input`, computed once per read and shared by every account. */
  digests?: Record<string, string>
}

/** The account copy changed after it was read; nothing was written over it. */
export class ClaudeProfileSettingsChangedError extends ClaudeProfileSurfaceError {
  constructor() {
    super('locked', 'Profile Claude settings changed while syncing')
  }
}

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

// Digests, not values, so proxy keys in settings are not stored a second time.
function digestSettings(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      createHash('sha256').update(JSON.stringify(entry)).digest('hex')
    ])
  )
}

/**
 * Orca's theme sync sets each folder's theme itself, keeps an account's own pick and restores what
 * it replaced, so its `custom:orca` in the System default is never copied over an existing account
 * copy. The record keeps the theme it replaced (or, when unknown, the last recorded one), so
 * releasing Orca's theme is not seen as an edit either.
 */
function orcaThemeDigest(
  defaults: Record<string, unknown>,
  source: ClaudeProfileSettingsSource,
  last: Record<string, unknown> | null
): { held: boolean; digest: unknown } {
  if (defaults.theme !== CLAUDE_ORCA_THEME_SETTING) {
    return { held: false, digest: undefined }
  }
  if (source.themeBeforeOrca === undefined) {
    return { held: true, digest: last?.theme }
  }
  return {
    held: true,
    digest:
      source.themeBeforeOrca === null
        ? undefined
        : digestSettings({ theme: source.themeBeforeOrca }).theme
  }
}

/**
 * Apply each top-level key the default home changed since the last sync, and keep the rest of
 * the profile copy so settings Claude saves there itself, like `/model`, survive the next launch.
 * A background pass (not a launch) never applies a missing System default file or replaces a copy
 * that has no record: a save in progress or a folder from before records must not wipe an idle
 * account; its next launch applies them as before.
 */
export function syncClaudeProfileSettings(
  sourceOrPath: string | ClaudeProfileSettingsSource,
  target: string,
  record: string,
  options: { background?: boolean } = {}
): ClaudeProfileSurfaceOutcome {
  // A linked copy belongs to the user; replacing or writing through it would edit their file.
  if (lstatIfPresent(target)?.isSymbolicLink()) {
    return 'user-owned'
  }
  // One stat site: the account copy's mode, and the System file's when only its path is given.
  const [existing, sourceStat] = [target, sourceOrPath].map((path) =>
    typeof path === 'string' ? statSync(path, { throwIfNoEntry: false }) : undefined
  )
  const source: ClaudeProfileSettingsSource =
    typeof sourceOrPath === 'string'
      ? { input: readClaudeProfileObject(sourceOrPath), mode: sourceStat?.mode }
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
  // An unparsable copy may be a save Claude is still writing.
  if (
    options.background &&
    (current.kind === 'unavailable' ||
      (current.kind === 'present' && (input.kind === 'absent' || !last)))
  ) {
    return 'unchanged'
  }
  source.digests ??= digestSettings(defaults)
  const digests = { ...source.digests }
  const theme = orcaThemeDigest(defaults, source, last)
  const holdTheme = theme.held && current.kind === 'present'
  if (holdTheme) {
    if (typeof theme.digest === 'string') {
      digests.theme = theme.digest
    } else {
      delete digests.theme
    }
  }
  // Without a record the default home wins whole, as every sync did before records.
  let settings = { ...defaults }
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
      if (Object.hasOwn(defaults, key)) {
        settings[key] = defaults[key]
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
  // The account copy first, then its record.
  const writes: { path: string; text: string; mode: number }[] = []
  if (!unchanged) {
    // Never wider than either file: the account copy can hold its own keys, the System one its own.
    const sourceMode = source.mode === undefined ? 0o600 : source.mode & 0o777
    const mode = existing ? existing.mode & 0o777 & sourceMode : 0o600 & sourceMode
    const contents = `${JSON.stringify(settings, null, 2)}\n`
    // Only over the bytes merged from, re-read here and renamed over, never moved aside: a running
    // Claude that reads the copy missing saves over every key. A save landing between this re-read
    // and the rename is still replaced; Node has no compare-and-rename, so that pair is the window.
    const now = readClaudeProfileObject(target)
    if (
      (now.kind === 'absent' ? null : now.text) !==
      (current.kind === 'absent' ? null : current.text)
    ) {
      throw new ClaudeProfileSettingsChangedError()
    }
    writes.push({ path: target, text: contents, mode })
    outcome = 'synced'
  }
  if (JSON.stringify(digests) !== JSON.stringify(last)) {
    writes.push({ path: record, text: `${JSON.stringify(digests)}\n`, mode: 0o600 })
  }
  for (const write of writes) {
    writeFileAtomically(write.path, write.text, { mode: write.mode })
  }
  return outcome
}
