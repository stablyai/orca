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
import type {
  HookDefinition,
  HooksConfig
} from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { orcaPermissionRows } from '../../../claude/hooks/claude-permission-hook-rows'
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
import { isPlainRecord } from '../../../../shared/validation/plain-record'

export function digestValue(entry: unknown): string {
  return createHash('sha256').update(JSON.stringify(entry)).digest('hex')
}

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

/** Everyone's hook rows but Orca's, by digest. */
function userHookRows(config: Record<string, unknown>): Map<string, [string, HookDefinition]> {
  const hooks = isPlainRecord(config.hooks) ? (removeManagedHooks(config).config.hooks ?? {}) : {}
  return new Map(
    Object.entries(hooks).flatMap(([event, rows]) =>
      Array.isArray(rows)
        ? rows.map((row): [string, [string, HookDefinition]] => [
            digestValue([event, row]),
            [event, row]
          ])
        : []
    )
  )
}

/** Another app's PermissionRequest hook turns the skip variable off, so an account that uses it goes without. */
function withoutUserApprovalHooks(settings: Record<string, unknown>): {
  settings: Record<string, unknown>
  withheld: string[]
} {
  const withheld = [...userHookRows(settings)]
    .filter(([, [event]]) => event === 'PermissionRequest')
    .map(([digest]) => digest)
  if (withheld.length === 0) {
    return { settings, withheld }
  }
  const hooks = isPlainRecord(settings.hooks) ? settings.hooks : {}
  const { PermissionRequest: rows, ...others } = hooks
  const orcas = orcaPermissionRows(rows)
  return {
    settings: {
      ...settings,
      hooks: { ...others, ...(orcas.length > 0 && { PermissionRequest: orcas }) }
    },
    withheld
  }
}

/** The account's hooks with the rows the default home added or dropped since the last sync. Orca's own stay the
 *  account's while both homes have some: the install that follows places them and keeps their options. */
function mergeHooks(
  defaults: Record<string, unknown>,
  account: Record<string, unknown>,
  last: { hooks?: unknown; hookRows?: unknown },
  withheld: readonly string[]
): HooksConfig['hooks'] {
  const [shared, own] = [userHookRows(defaults), userHookRows(account)]
  // Earlier records have no rows, only a digest that tells whether the account still holds that copy.
  const isLastCopy = own.size > 0 && digestValue(account.hooks) === last.hooks
  const lastRows = last.hookRows ?? (isLastCopy ? [...own.keys()] : [])
  const synced = new Set<unknown>([
    ...(Array.isArray(lastRows) ? lastRows : []),
    // Copied to the account before it went without them.
    ...withheld
  ])
  const merged: NonNullable<HooksConfig['hooks']> = {}
  for (const [digest, [event, row]] of new Map([...shared, ...own])) {
    // A synced row that one of them lacks was dropped or rewritten there.
    if (!synced.has(digest) || (shared.has(digest) && own.has(digest))) {
      merged[event] = [...(merged[event] ?? []), row]
    }
  }
  const settings: HooksConfig = { hooks: merged }
  const bothHaveOrcas = [defaults, account].every(
    (config) => isPlainRecord(config.hooks) && removeManagedHooks(config).changed
  )
  syncUserHooks(settings, bothHaveOrcas ? account : defaults)
  return settings.hooks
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
  legacy: { env: string[]; mcpServers?: string },
  withheld: readonly string[]
): Record<string, unknown> {
  if (current.kind !== 'present') {
    return { ...defaults }
  }
  const { hookRows, ...last } = lastSync.kind === 'present' ? lastSync.value : {}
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
    if (key === 'hooks') {
      const hooks = mergeHooks(defaults, current.value, { hooks: last.hooks, hookRows }, withheld)
      if (Object.hasOwn(defaults, key) || Object.keys(hooks ?? {}).length > 0) {
        settings.hooks = hooks ?? {}
      } else {
        delete settings.hooks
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
  isPrivateFile = privateProfileFiles(dirname(source)),
  skipsPermissionGuard = false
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
  const shared = mode === 'resume' ? {} : selectSharedSettings(personal)
  const { settings: defaults, withheld } = skipsPermissionGuard
    ? withoutUserApprovalHooks(shared)
    : { settings: shared, withheld: [] }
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
  const hookRows = [...userHookRows(defaults).keys()]
  const next: Record<string, unknown> =
    mode === 'resume' ? { ...previous } : { ...digests, ...(hookRows.length > 0 && { hookRows }) }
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
        mode: 0o600
      })
      outcome = 'synced'
      continue
    }
    const account = current.kind === 'present' ? current.value : {}
    const settings =
      mode === 'resume'
        ? { ...account }
        : mergeSettings(defaults, digests, current, lastSync, legacy, withheld)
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
