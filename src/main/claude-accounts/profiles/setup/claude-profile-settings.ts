import { statSync } from 'node:fs'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { readClaudeProfileObject } from '../claude-profile-paths'
import {
  claudeSettingsSourceDigest,
  createSettingsSyncRecord,
  heldSettingKeys,
  mergeClaudeProfileSettings,
  withoutKeys
} from './claude-profile-settings-merge'
import { lstatIfPresent } from './claude-profile-prompt-history'
import {
  ClaudeProfileSurfaceError,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'

/**
 * Apply what the default home changed since the last sync, and keep the rest of the profile
 * copy so settings Claude saves there itself, like `/model`, survive the next launch.
 */
export function syncClaudeProfileSettings(
  source: string,
  target: string,
  record: string
): { outcome: ClaudeProfileSurfaceOutcome; source: string } {
  const input = readClaudeProfileObject(source)
  if (input.kind === 'unavailable') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
  }
  const defaults = input.kind === 'present' ? input.value : {}
  const synced = claudeSettingsSourceDigest(input.kind === 'present' ? input.value : null)
  if (lstatIfPresent(target)?.isSymbolicLink()) {
    return { outcome: 'user-owned', source: synced }
  }
  const current = readClaudeProfileObject(target)
  // Replace a copy that does not parse, but never one that could not be read.
  if (current.kind === 'unavailable' && !(current.error instanceof SyntaxError)) {
    throw new ClaudeProfileSurfaceError('unreadable', 'Profile Claude settings are unreadable')
  }
  const lastSync = readClaudeProfileObject(record)
  const held = heldSettingKeys(defaults)
  // Without a record the default home wins whole, as every sync did before records, except keys
  // another Orca writer owns in the folder.
  const settings =
    current.kind === 'present' && lastSync.kind === 'present'
      ? mergeClaudeProfileSettings(defaults, current.value, lastSync.value)
      : {
          ...withoutKeys(defaults, held),
          ...(current.kind === 'present'
            ? Object.fromEntries(Object.entries(current.value).filter(([key]) => held.has(key)))
            : {})
        }
  const unchanged =
    current.kind === 'present'
      ? JSON.stringify(settings) === JSON.stringify(current.value)
      : current.kind === 'absent' && input.kind === 'absent'
  let outcome: ClaudeProfileSurfaceOutcome = 'unchanged'
  if (!unchanged) {
    writeFileAtomically(target, `${JSON.stringify(settings, null, 2)}\n`, {
      mode: input.kind === 'present' ? statSync(source).mode & 0o777 : 0o600
    })
    outcome = 'synced'
  }
  const next = createSettingsSyncRecord(
    defaults,
    held,
    lastSync.kind === 'present' ? lastSync.value : null
  )
  if (
    JSON.stringify(next) !== JSON.stringify(lastSync.kind === 'present' ? lastSync.value : null)
  ) {
    writeFileAtomically(record, `${JSON.stringify(next)}\n`, { mode: 0o600 })
  }
  return { outcome, source: synced }
}
