import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { readClaudeProfileObject, type ClaudeProfileRead } from '../claude-profile-paths'
import { lstatIfPresent } from './claude-profile-prompt-history'
import {
  ClaudeProfileSurfaceError,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'
import { CLAUDE_AUTH_ENV_VARS, isAuthLikeCustomHeaders } from '../../runtime-auth/environment'

// Auth settings stay per account so one login never answers for another.
const PRIVATE_SETTINGS_KEYS = new Set([
  'apiKeyHelper',
  'awsAuthRefresh',
  'awsCredentialExport',
  'forceLoginMethod',
  'forceLoginOrgUUID'
])

const PRIVATE_ENV_KEYS: ReadonlySet<string> = new Set(CLAUDE_AUTH_ENV_VARS)

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPrivateEnvEntry(name: string, value: unknown): boolean {
  const normalized = name.toUpperCase()
  if (PRIVATE_ENV_KEYS.has(normalized)) {
    return true
  }
  return (
    normalized === 'ANTHROPIC_CUSTOM_HEADERS' &&
    typeof value === 'string' &&
    isAuthLikeCustomHeaders(value)
  )
}

function selectSharedSettings(source: Record<string, unknown>): Record<string, unknown> {
  const shared: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    if (PRIVATE_SETTINGS_KEYS.has(key)) {
      continue
    }
    if (key === 'env' && isPlainRecord(value)) {
      const sharedEnv = Object.fromEntries(
        Object.entries(value).filter(([name, entry]) => !isPrivateEnvEntry(name, entry))
      )
      if (Object.keys(sharedEnv).length > 0 || Object.keys(value).length === 0) {
        shared.env = sharedEnv
      }
      continue
    }
    shared[key] = value
  }
  return shared
}

function selectPrivateEnv(value: unknown): Record<string, unknown> {
  if (!isPlainRecord(value)) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(value).filter(([name, entry]) => isPrivateEnvEntry(name, entry))
  )
}

function digestValue(entry: unknown): string {
  return createHash('sha256').update(JSON.stringify(entry)).digest('hex')
}

// Digests, not values, so proxy keys in settings are not stored a second time.
function digestSettings(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, digestValue(entry)]))
}

function mergeSettings(
  defaults: Record<string, unknown>,
  digests: Record<string, string>,
  current: ClaudeProfileRead<Record<string, unknown>>,
  lastSync: ClaudeProfileRead<Record<string, unknown>>,
  legacyEnvDigest?: string
): Record<string, unknown> {
  if (current.kind !== 'present') {
    return { ...defaults }
  }
  const applySharedKey = (settings: Record<string, unknown>, key: string): void => {
    if (PRIVATE_SETTINGS_KEYS.has(key)) {
      return
    }
    if (key === 'env') {
      const privateEnv = selectPrivateEnv(current.value.env)
      const hasPrivateEnv = Object.keys(privateEnv).length > 0
      if (Object.hasOwn(defaults, 'env') && isPlainRecord(defaults.env)) {
        if (hasPrivateEnv) {
          const privateNames = new Set(Object.keys(privateEnv).map((name) => name.toUpperCase()))
          const sharedEnv = Object.fromEntries(
            Object.entries(defaults.env).filter(([name]) => !privateNames.has(name.toUpperCase()))
          )
          settings.env = { ...sharedEnv, ...privateEnv }
        } else {
          settings.env = defaults.env
        }
      } else if (hasPrivateEnv) {
        settings.env = privateEnv
      } else if (Object.hasOwn(defaults, 'env')) {
        settings.env = defaults.env
      } else {
        delete settings.env
      }
      return
    }
    if (Object.hasOwn(defaults, key)) {
      settings[key] = defaults[key]
    } else {
      delete settings[key]
    }
  }
  // Without a record the default home wins whole, except the account's own sign-in keys.
  if (lastSync.kind !== 'present') {
    const settings: Record<string, unknown> = { ...defaults }
    for (const key of PRIVATE_SETTINGS_KEYS) {
      if (Object.hasOwn(current.value, key)) {
        settings[key] = current.value[key]
      }
    }
    if (Object.hasOwn(current.value, 'env')) {
      applySharedKey(settings, 'env')
    }
    return settings
  }
  const last = lastSync.value
  const settings = { ...current.value }
  for (const key of new Set([...Object.keys(digests), ...Object.keys(last)])) {
    if (
      last[key] === digests[key] ||
      (key === 'env' && legacyEnvDigest !== undefined && last[key] === legacyEnvDigest)
    ) {
      continue
    }
    applySharedKey(settings, key)
  }
  return settings
}

// forceLogin* only restrict which login is accepted, so a same-org account matches them on purpose.
const COPIED_CREDENTIAL_KEYS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport'] as const

// A sign-in value equal to the default home's is a copy from before sign-in keys stopped being
// shared, and it would answer instead of the account's own login. Values the account set differently stay.
function withoutCopiedSignIn(
  settings: Record<string, unknown>,
  source: Record<string, unknown>
): Record<string, unknown> {
  const kept = { ...settings }
  for (const key of COPIED_CREDENTIAL_KEYS) {
    if (
      Object.hasOwn(kept, key) &&
      Object.hasOwn(source, key) &&
      digestValue(kept[key]) === digestValue(source[key])
    ) {
      delete kept[key]
    }
  }
  if (isPlainRecord(kept.env) && isPlainRecord(source.env)) {
    const defaultEnv = new Map(
      Object.entries(source.env).map(([name, value]) => [name.toUpperCase(), value])
    )
    const env = Object.fromEntries(
      Object.entries(kept.env).filter(
        ([name, value]) =>
          !isPrivateEnvEntry(name, value) || defaultEnv.get(name.toUpperCase()) !== value
      )
    )
    if (Object.keys(env).length > 0 || Object.keys(kept.env).length === 0) {
      kept.env = env
    } else {
      delete kept.env
    }
  }
  return kept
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
  const defaults = input.kind === 'present' ? selectSharedSettings(input.value) : {}
  const legacyEnvDigest =
    input.kind === 'present' && Object.hasOwn(input.value, 'env')
      ? digestValue(input.value.env)
      : undefined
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
    const merged = mergeSettings(defaults, digests, current, lastSync, legacyEnvDigest)
    const settings = input.kind === 'present' ? withoutCopiedSignIn(merged, input.value) : merged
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
