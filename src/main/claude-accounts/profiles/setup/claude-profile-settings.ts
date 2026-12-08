import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { readClaudeProfileObject, type ClaudeProfileRead } from '../claude-profile-paths'
import { lstatIfPresent } from './claude-profile-prompt-history'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../runtime-auth/environment'
import {
  ClaudeProfileSurfaceError,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'

// Digests, not values, so proxy keys in settings are not stored a second time.
function digestSettings(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      createHash('sha256').update(JSON.stringify(entry)).digest('hex')
    ])
  )
}

const NON_SUBSCRIPTION_ENV_NAMES = new Set<string>(CLAUDE_NON_SUBSCRIPTION_ENV)

// Why: Claude prefers keys and gateways over the profile's login, leaving the account unused.
export function withoutClaudeNonSubscriptionSettings(
  settings: Record<string, unknown>
): Record<string, unknown> {
  const { apiKeyHelper: _apiKeyHelper, ...rest } = settings
  const env = rest.env
  if (typeof env !== 'object' || env === null || Array.isArray(env)) {
    return rest
  }
  const kept = Object.fromEntries(
    Object.entries(env).filter(([name]) => !NON_SUBSCRIPTION_ENV_NAMES.has(name.toUpperCase()))
  )
  if (Object.keys(kept).length > 0) {
    rest.env = kept
  } else {
    delete rest.env
  }
  return rest
}

function mergeSettings(
  defaults: Record<string, unknown>,
  digests: Record<string, string>,
  current: ClaudeProfileRead<Record<string, unknown>>,
  lastSync: ClaudeProfileRead<Record<string, unknown>>
): Record<string, unknown> {
  if (current.kind !== 'present') {
    return { ...defaults }
  }
  // Without a record the default home wins whole, as every sync did before records.
  let settings = { ...defaults }
  if (lastSync.kind === 'present') {
    const last = lastSync.value
    settings = { ...current.value }
    for (const key of new Set([...Object.keys(digests), ...Object.keys(last)])) {
      if (last[key] === digests[key]) {
        continue
      }
      if (Object.hasOwn(defaults, key)) {
        settings[key] = defaults[key]
      } else {
        delete settings[key]
      }
    }
  }
  return settings
}

/**
 * Apply each top-level key the default home changed since the last sync, and keep the rest of
 * the profile copy so settings Claude saves there itself, like `/model`, survive the next launch.
 */
export function syncClaudeProfileSettings(
  source: string,
  target: string,
  record: string
): ClaudeProfileSurfaceOutcome {
  if (lstatIfPresent(target)?.isSymbolicLink()) {
    return 'user-owned'
  }
  const input = readClaudeProfileObject(source)
  if (input.kind === 'unavailable') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
  }
  const defaults = withoutClaudeNonSubscriptionSettings(input.kind === 'present' ? input.value : {})
  const lastSync = readClaudeProfileObject(record)
  const digests = digestSettings(defaults)
  let outcome: ClaudeProfileSurfaceOutcome | undefined
  let planned: { read: string; settings: Record<string, unknown> } | undefined
  // Write only once a fresh read matches the merge's input, so a save made meanwhile is merged too.
  for (let reads = 0; reads < 4 && !outcome; reads++) {
    const current = readClaudeProfileObject(target)
    // Replace a copy that does not parse, but never one that could not be read.
    if (current.kind === 'unavailable' && !(current.error instanceof SyntaxError)) {
      throw new ClaudeProfileSurfaceError('unreadable', 'Profile Claude settings are unreadable')
    }
    const read =
      current.kind === 'present'
        ? JSON.stringify(current.value)
        : current.kind === 'absent'
          ? ''
          : `unparsed:${current.text}`
    if (planned?.read === read) {
      writeFileAtomically(target, `${JSON.stringify(planned.settings, null, 2)}\n`, {
        mode: input.kind === 'present' ? statSync(source).mode & 0o777 : 0o600
      })
      outcome = 'synced'
      continue
    }
    const settings = withoutClaudeNonSubscriptionSettings(
      mergeSettings(defaults, digests, current, lastSync)
    )
    const unchanged =
      current.kind === 'present'
        ? JSON.stringify(settings) === read
        : current.kind === 'absent' && input.kind === 'absent'
    if (unchanged) {
      outcome = 'unchanged'
    }
    planned = { read, settings }
  }
  if (!outcome) {
    throw new ClaudeProfileSurfaceError('locked', 'Profile Claude settings kept changing')
  }
  if (
    JSON.stringify(digests) !== JSON.stringify(lastSync.kind === 'present' ? lastSync.value : null)
  ) {
    writeFileAtomically(record, `${JSON.stringify(digests)}\n`, { mode: 0o600 })
  }
  return outcome
}
