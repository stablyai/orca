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
import { readFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { CLAUDE_AUTH_ENV_VARS, isAuthLikeCustomHeaders } from '../../runtime-auth/environment'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { writePluginFileAtomically } from '../../../plugins/installation/plugin-atomic-file-write'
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
import {
  digestSettingEntries,
  digestValue,
  isEntrySetting,
  mergeSettingEntries
} from './claude-profile-setting-entries'
import { isBlankFileContent } from '#shared/file-content/blank-file-content'
import { isPlainRecord } from '#shared/validation/plain-record'

// Digests, not values, so proxy keys in settings are not stored a second time.
export function digestSettings(value: Record<string, unknown>): Record<string, string> {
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
    } else if (isEntrySetting(key) && lastSync.kind === 'present') {
      const merged = mergeSettingEntries(key, defaults[key], current.value[key], lastSync.value)
      if (merged === undefined) {
        delete settings[key]
      } else {
        settings[key] = merged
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

type StatusLineSync = { copied?: string; pending?: true }

function syncStatusLine(
  personal: Record<string, unknown>,
  account: Record<string, unknown>,
  settings: Record<string, unknown>,
  copied: string | undefined,
  held: boolean
): StatusLineSync {
  const accountDigest =
    account.statusLine === undefined ? undefined : digestValue(account.statusLine)
  const slot = getStatusLineSlotState(personal)
  const personalDigest =
    personal.statusLine === undefined ? undefined : digestValue(personal.statusLine)
  const owned =
    accountDigest !== undefined && accountDigest !== copied && accountDigest !== personalDigest
  const pending = held && slot === 'managed'
  const keepManaged =
    held && personal.statusLine === undefined && getStatusLineSlotState(account) === 'managed'
  const keep = owned || pending || keepManaged || personalDigest === copied
  const value = keep ? account.statusLine : personal.statusLine
  if (value === undefined) {
    delete settings.statusLine
  } else {
    settings.statusLine = value
  }
  return {
    copied: keep && accountDigest !== personalDigest ? copied : personalDigest,
    ...(pending && { pending: true })
  }
}

/**
 * Apply each top-level key the default home changed since the last sync, and keep the rest of
 * the profile copy so settings Claude saves there itself, like `/model`, survive the next launch.
 */
export async function syncClaudeProfileSettings(
  source: string,
  target: string,
  record: string,
  mode: 'normal' | 'defer' | 'resume' = 'normal',
  isPrivateFile = privateProfileFiles(dirname(source))
): Promise<ClaudeProfileSurfaceOutcome> {
  if (lstatIfPresent(target)?.isSymbolicLink()) {
    return 'user-owned'
  }
  if (await isPrivateFile(source, 'settings')) {
    return 'absent'
  }
  const sourceEntry = statSync(source, { throwIfNoEntry: false })
  // Reading a FIFO would block until something writes to it.
  const input = sourceEntry && !sourceEntry.isFile() ? undefined : readClaudeProfileObject(source)
  if (!input || input.kind === 'unavailable') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude settings are unreadable')
  }
  if (input.kind === 'absent' && basename(source) === 'settings.local.json') {
    return 'absent'
  }
  const personal = input.kind === 'present' ? input.value : {}
  const skipManagedHooks = mode === 'defer'
  const defaults = mode === 'resume' ? {} : selectSharedSettings(personal)
  const legacy = {
    env: legacyEnvDigests(personal.env),
    mcpServers: isPlainRecord(personal.mcpServers) ? digestValue(personal.mcpServers) : undefined
  }
  const lastSync = readClaudeProfileObject(record)
  const previous = lastSync.kind === 'present' ? lastSync.value : null
  const last = previous?.statusLine
  const tracked = isPlainRecord(last)
  if (mode === 'resume' && !tracked) {
    return 'unchanged'
  }
  const copied = tracked ? last.copied : last
  const digests = digestSettings(defaults)
  const next: Record<string, unknown> =
    mode === 'resume' ? { ...previous } : { ...digests, ...digestSettingEntries(defaults) }
  let outcome: ClaudeProfileSurfaceOutcome | undefined
  let planned: { read: string; settings: Record<string, unknown> } | undefined
  let kept: string | undefined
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
      // A typing mistake must not cost the settings that only this account has. Named by content, so
      // starts that cannot replace the file do not pile up copies. Read again before replacing.
      if (
        current.kind === 'unavailable' &&
        !isBlankFileContent(current.text ?? '') &&
        kept !== read
      ) {
        const broken = await readFile(target)
        const digest = createHash('sha256').update(broken).digest('hex')
        const copy = `${target}.corrupt-${digest.slice(0, 16)}`
        await writePluginFileAtomically(copy, broken, { mode: 0o600 })
        console.warn(`[claude-accounts] Claude settings did not parse; kept a copy at ${copy}`)
        kept = read
        continue
      }
      writeFileAtomically(target, `${JSON.stringify(planned.settings, null, 2)}\n`, {
        mode: 0o600
      })
      outcome = 'synced'
      continue
    }
    const account = current.kind === 'present' ? current.value : {}
    const settings =
      mode === 'resume'
        ? { ...account }
        : mergeSettings(defaults, digests, current, lastSync, legacy)
    if (skipManagedHooks && settings.hooks !== account.hooks) {
      syncUserHooks(settings, account)
    }
    if (skipManagedHooks || tracked) {
      next.statusLine = syncStatusLine(
        personal,
        account,
        settings,
        typeof copied === 'string' ? copied : undefined,
        skipManagedHooks
      )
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
  const serialized = JSON.stringify(next)
  if (serialized !== JSON.stringify(previous)) {
    writeFileAtomically(record, `${serialized}\n`, { mode: 0o600 })
  }
  return outcome
}
