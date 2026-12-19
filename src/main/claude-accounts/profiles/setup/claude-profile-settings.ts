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
import {
  createManagedCommandMatcher,
  hookDefinitionHasManagedCommand,
  removeManagedCommands,
  type ManagedCommandPredicate
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  getManagedScriptFileName,
  removeManagedStatusLine
} from '../../../claude/hooks/hook-settings'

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

function stripManagedClaudeHooks(hooks: Record<string, unknown>): Record<string, unknown> {
  const isManaged = createManagedCommandMatcher(getManagedScriptFileName())
  return Object.fromEntries(
    Object.entries(hooks).flatMap(([eventName, defs]) => {
      const remaining = Array.isArray(defs) ? removeManagedCommands(defs, isManaged) : defs
      return !Array.isArray(remaining) || remaining.length > 0 ? [[eventName, remaining]] : []
    })
  )
}

function selectManagedHookDefinition(
  definition: unknown,
  isManaged: ManagedCommandPredicate
): Record<string, unknown>[] {
  if (!isPlainRecord(definition) || !hookDefinitionHasManagedCommand(definition, isManaged)) {
    return []
  }
  const entries = Object.entries(definition).flatMap(([key, entry]): [string, unknown][] => {
    if (key === 'command' || key === 'bash' || key === 'powershell') {
      return typeof entry === 'string' && isManaged(entry) ? [[key, entry]] : []
    }
    if (key === 'hooks') {
      const nested = Array.isArray(entry)
        ? entry.filter((h) => hookDefinitionHasManagedCommand({ hooks: [h] }, isManaged))
        : []
      return nested.length > 0 ? [[key, nested]] : []
    }
    return [[key, entry]]
  })
  return [Object.fromEntries(entries)]
}

function mergeDeclinedClaudeHooks(
  defaults: Record<string, unknown>,
  currentHooks: unknown
): Record<string, unknown> | undefined {
  const shared = isPlainRecord(defaults.hooks) ? defaults.hooks : null
  const merged: Record<string, unknown> = shared ? { ...shared } : {}
  if (isPlainRecord(currentHooks)) {
    const isManaged = createManagedCommandMatcher(getManagedScriptFileName())
    for (const [eventName, defs] of Object.entries(currentHooks)) {
      const kept = Array.isArray(defs)
        ? defs.flatMap((def) => selectManagedHookDefinition(def, isManaged))
        : []
      if (kept.length > 0) {
        const existing = merged[eventName]
        merged[eventName] = Array.isArray(existing) ? [...existing, ...kept] : (existing ?? kept)
      }
    }
  }
  return shared || Object.keys(merged).length > 0 ? merged : undefined
}

function hasManagedClaudeStatusLine(value: unknown): boolean {
  return removeManagedStatusLine({ statusLine: value }).changed
}

function selectSharedSettings(
  source: Record<string, unknown>,
  excludeManagedHooks = false
): Record<string, unknown> {
  const shared: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    if (PRIVATE_SETTINGS_KEYS.has(key)) {
      continue
    }
    if (excludeManagedHooks && key === 'hooks' && isPlainRecord(value)) {
      const sharedHooks = stripManagedClaudeHooks(value)
      if (Object.keys(sharedHooks).length > 0 || Object.keys(value).length === 0) {
        shared.hooks = sharedHooks
      }
      continue
    }
    if (excludeManagedHooks && key === 'statusLine' && hasManagedClaudeStatusLine(value)) {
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
  legacyEnvDigest?: string,
  excludeManagedHooks = false
): Record<string, unknown> {
  if (current.kind !== 'present') {
    return { ...defaults }
  }
  const applySharedKey = (settings: Record<string, unknown>, key: string): void => {
    if (PRIVATE_SETTINGS_KEYS.has(key)) {
      return
    }
    // Denial never removes managed entries already present in an existing account folder.
    if (excludeManagedHooks && key === 'hooks') {
      const merged = mergeDeclinedClaudeHooks(defaults, current.value.hooks)
      if (merged !== undefined) {
        settings.hooks = merged
        return
      }
    } else if (
      excludeManagedHooks &&
      key === 'statusLine' &&
      !Object.hasOwn(defaults, 'statusLine') &&
      hasManagedClaudeStatusLine(current.value.statusLine)
    ) {
      settings.statusLine = current.value.statusLine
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
    if (excludeManagedHooks) {
      for (const key of ['hooks', 'statusLine']) {
        if (Object.hasOwn(current.value, key)) {
          applySharedKey(settings, key)
        }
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

/**
 * Apply each top-level key the default home changed since the last sync, and keep the rest of
 * the profile copy so settings Claude saves there itself, like `/model`, survive the next launch.
 */
export function syncClaudeProfileSettings(
  source: string,
  target: string,
  record: string,
  options?: { excludeManagedHooks?: boolean }
): ClaudeProfileSurfaceOutcome {
  if (lstatIfPresent(target)?.isSymbolicLink()) {
    return 'user-owned'
  }
  const input = readClaudeProfileObject(source)
  if (input.kind === 'unavailable') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
  }
  const excludeManagedHooks = options?.excludeManagedHooks === true
  const defaults =
    input.kind === 'present' ? selectSharedSettings(input.value, excludeManagedHooks) : {}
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
    const settings = mergeSettings(
      defaults,
      digests,
      current,
      lastSync,
      legacyEnvDigest,
      excludeManagedHooks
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
