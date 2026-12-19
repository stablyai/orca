import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { CLAUDE_AUTH_ENV_VARS, isAuthLikeCustomHeaders } from '../../runtime-auth/environment'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { readClaudeProfileObject, type ClaudeProfileRead } from '../claude-profile-paths'
import { privateProfileFiles } from './claude-profile-sharing'
import { lstatIfPresent } from './claude-profile-prompt-history'
import {
  ClaudeProfileSurfaceError,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'
import {
  isPrivateSetting,
  mergeSharedServers,
  privateClaudeEnv,
  selectSharedSettings
} from './claude-profile-private-settings'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function digestValue(entry: unknown): string {
  return createHash('sha256').update(JSON.stringify(entry)).digest('hex')
}

// Digests, not values, so proxy keys in settings are not stored a second time.
function digestSettings(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, digestValue(entry)]))
}

// Earlier records hashed either the entire environment or only removed sign-in values.
function legacyEnvDigests(env: unknown): string[] {
  if (!isPlainRecord(env)) {
    return []
  }
  const authKeys: readonly string[] = CLAUDE_AUTH_ENV_VARS
  const filtered = Object.entries(env).filter(([name, value]) => {
    const key = name.toUpperCase()
    return (
      !authKeys.includes(key) &&
      !(
        key === 'ANTHROPIC_CUSTOM_HEADERS' &&
        typeof value === 'string' &&
        isAuthLikeCustomHeaders(value)
      )
    )
  })
  const raw = digestValue(env)
  return filtered.length ? [raw, digestValue(Object.fromEntries(filtered))] : [raw]
}

function mergeSettings(
  defaults: Record<string, unknown>,
  digests: Record<string, string>,
  current: ClaudeProfileRead<Record<string, unknown>>,
  lastSync: ClaudeProfileRead<Record<string, unknown>>,
  legacy: { env: string[]; mcpServers?: string }
): Record<string, unknown> {
  if (current.kind !== 'present') {
    return { ...defaults }
  }
  const applySharedKey = (settings: Record<string, unknown>, key: string): void => {
    if (isPrivateSetting(key)) {
      return
    }
    if (key === 'env') {
      const privateEnv = privateClaudeEnv(current.value.env)
      if (isPlainRecord(defaults.env) || Object.keys(privateEnv).length > 0) {
        settings.env = { ...(isPlainRecord(defaults.env) ? defaults.env : {}), ...privateEnv }
      } else {
        delete settings.env
      }
      return
    }
    if (key === 'mcpServers') {
      const shared = isPlainRecord(defaults.mcpServers) ? defaults.mcpServers : undefined
      const servers = mergeSharedServers(current.value.mcpServers, shared ?? {})
      if (shared || Object.keys(servers).length > 0) {
        settings.mcpServers = servers
      } else {
        delete settings.mcpServers
      }
    } else if (Object.hasOwn(defaults, key)) {
      settings[key] = defaults[key]
    } else {
      delete settings[key]
    }
  }
  // Without a record the default home wins whole, except the account's own sign-in keys.
  if (lastSync.kind !== 'present') {
    const settings: Record<string, unknown> = { ...defaults }
    for (const key of Object.keys(current.value)) {
      if (isPrivateSetting(key)) {
        settings[key] = current.value[key]
      }
    }
    for (const key of ['env', 'mcpServers']) {
      if (Object.hasOwn(current.value, key)) {
        applySharedKey(settings, key)
      }
    }
    return settings
  }
  const last = lastSync.value
  const settings = { ...current.value }
  for (const key of new Set([...Object.keys(digests), ...Object.keys(last)])) {
    if (
      last[key] === digests[key] ||
      (key === 'env' && typeof last[key] === 'string' && legacy.env.includes(last[key])) ||
      (key === 'mcpServers' && legacy.mcpServers !== undefined && last[key] === legacy.mcpServers)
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
export async function syncClaudeProfileSettings(
  source: string,
  target: string,
  record: string,
  isPrivateFile = privateProfileFiles(dirname(source))
): Promise<ClaudeProfileSurfaceOutcome> {
  if (lstatIfPresent(target)?.isSymbolicLink()) {
    return 'user-owned'
  }
  if (await isPrivateFile(source, 'settings')) {
    return 'absent'
  }
  const input = readClaudeProfileObject(source)
  if (input.kind === 'unavailable') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
  }
  if (input.kind === 'absent' && basename(source) === 'settings.local.json') {
    return 'absent'
  }
  const personal = input.kind === 'present' ? input.value : {}
  const defaults = selectSharedSettings(personal)
  const legacy = {
    env: legacyEnvDigests(personal.env),
    mcpServers: isPlainRecord(personal.mcpServers) ? digestValue(personal.mcpServers) : undefined
  }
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
    const settings = mergeSettings(defaults, digests, current, lastSync, legacy)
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
