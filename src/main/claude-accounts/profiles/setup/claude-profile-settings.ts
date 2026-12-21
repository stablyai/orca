import {
  getManagedScriptFileName,
  getStatusLineSlotState,
  removeManagedHooks
} from '../../../claude/hooks/hook-settings'
import {
  createManagedCommandMatcher,
  hookHasManagedCommand,
  hookDefinitionHasManagedCommand
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HooksConfig } from '../../../agent-hooks/installation/configuration/hook-config-schema'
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

// Keep only the account's managed commands alongside the latest personal user commands.
function syncUserHooks(settings: HooksConfig, current: HooksConfig): void {
  const filtered = removeManagedHooks(settings)
  const hooks = filtered.config.hooks ?? {}
  const matches = createManagedCommandMatcher(getManagedScriptFileName())
  let changed = filtered.changed
  for (const [event, definitions] of Object.entries(current.hooks ?? {})) {
    if (!Array.isArray(definitions)) {
      continue
    }
    for (const definition of definitions) {
      if (!hookDefinitionHasManagedCommand(definition, matches)) {
        continue
      }
      const managed = { ...definition }
      for (const key of ['command', 'bash', 'powershell'] as const) {
        if (!matches(managed[key])) {
          delete managed[key]
        }
      }
      if (Array.isArray(managed.hooks)) {
        managed.hooks = managed.hooks.filter((hook) => hookHasManagedCommand(hook, matches))
      }
      const user = hooks[event]
      hooks[event] = [...(Array.isArray(user) ? user : []), managed]
      changed = true
    }
  }
  if (changed) {
    if (Object.keys(hooks).length) {
      settings.hooks = hooks
    } else {
      delete settings.hooks
    }
  }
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

/**
 * Apply each top-level key the default home changed since the last sync, and keep the rest of
 * the profile copy so settings Claude saves there itself, like `/model`, survive the next launch.
 */
export function syncClaudeProfileSettings(
  source: string,
  target: string,
  record: string,
  mode: 'normal' | 'defer' | 'resume' = 'normal'
): ClaudeProfileSurfaceOutcome {
  if (lstatIfPresent(target)?.isSymbolicLink()) {
    return 'user-owned'
  }
  const input = readClaudeProfileObject(source)
  if (input.kind === 'unavailable') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
  }
  const skipManagedHooks = mode === 'defer'
  const defaults =
    input.kind !== 'present'
      ? {}
      : mode === 'resume'
        ? { statusLine: input.value.statusLine }
        : selectSharedSettings(input.value)
  const legacyEnvDigest =
    mode !== 'resume' && input.kind === 'present' && Object.hasOwn(input.value, 'env')
      ? digestValue(input.value.env)
      : undefined
  const lastSync = readClaudeProfileObject(record)
  const previousStatusLine = lastSync.kind === 'present' ? lastSync.value.statusLine : undefined
  const deferredPrefix = 'deferred:'
  const previousDigest = typeof previousStatusLine === 'string' ? previousStatusLine : ''
  const pending = previousDigest.startsWith(deferredPrefix)
  const copiedDigest = pending ? previousDigest.slice(deferredPrefix.length) : previousDigest
  const managedStatusLine =
    (skipManagedHooks || pending) && getStatusLineSlotState(defaults) === 'managed'
  const retryStatusLine = pending && managedStatusLine
  if (mode === 'resume' && !retryStatusLine) {
    return 'unchanged'
  }
  const digests = digestSettings(defaults)
  // While deferred, track the last copy, not the personal value still waiting to land.
  if (skipManagedHooks && (managedStatusLine || pending)) {
    digests.statusLine = deferredPrefix + copiedDigest
  }
  let outcome: ClaudeProfileSurfaceOutcome | undefined
  let planned: { read: string; settings: Record<string, unknown> } | undefined
  // Write only once a fresh read matches the merge's input, so a save made meanwhile is merged too.
  for (let reads = 0; reads < 4 && !outcome; reads++) {
    const current = readClaudeProfileObject(target)
    // Replace a copy that does not parse, but never one that could not be read.
    if (
      current.kind === 'unavailable' &&
      (mode === 'resume' || !(current.error instanceof SyntaxError))
    ) {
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
    const account = current.kind === 'present' ? current.value : {}
    const settings =
      mode === 'resume'
        ? { ...account, statusLine: defaults.statusLine }
        : mergeSettings(defaults, digests, current, lastSync, legacyEnvDigest)
    if (skipManagedHooks && settings.hooks !== account.hooks) {
      syncUserHooks(settings, account)
    }
    if (skipManagedHooks && managedStatusLine) {
      delete settings.statusLine
    }
    if (
      Object.hasOwn(account, 'statusLine') &&
      (skipManagedHooks || (retryStatusLine && digestValue(account.statusLine) !== copiedDigest))
    ) {
      settings.statusLine = account.statusLine
    }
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
  const previous = lastSync.kind === 'present' ? lastSync.value : null
  const next = mode === 'resume' ? { ...previous, statusLine: digests.statusLine } : digests
  const serialized = JSON.stringify(next)
  if (serialized !== JSON.stringify(previous)) {
    writeFileAtomically(record, `${serialized}\n`, { mode: 0o600 })
  }
  return outcome
}
