import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { BoundedMap } from '#shared/collections/bounded-map'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import {
  loadWindowsSecurityAsync,
  type WindowsSecurityAddon
} from '#shared/secure-storage/windows-security-addon'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { asPlainRecord } from '#shared/validation/plain-record'
import { resolveClaudeGlobalConfigFileAsync } from '../../claude/configuration/claude-folder-trust-file-async'
import { claudeManagedSettingsFile } from '../../claude/configuration/claude-managed-settings-file'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import { readUserClaudeConfigDirAsSet } from '../profiles/claude-profile-paths'
import { readClaudeStateObjectAsync } from '../sign-in/claude-state-login'
import { claudeKeychainService } from './keychain'

const SWITCH = 'tengu_windows_credman'
const FORCE_SWITCH = 'CLAUDE_CODE_FORCE_WINDOWS_CREDMAN'
const ENTRY_USER = 'claude-code-user'
export const MAX_PIECES = 256
const PIECE_CHARS = 2400
const REWRITE_RETRY_DELAYS_MS = [25, 50]
const ERROR_NOT_FOUND = 1168
// Access denied, no logon session, service unavailable.
const REFUSED_BY_WINDOWS = new Set([5, 1312, 1722])

export type ClaudeWindowsLoginLocation = {
  /** Where Claude keeps `.credentials.json`; defaults to `~/.claude`. */
  credentialsFileConfigDir?: string
  /** CLAUDE_CONFIG_DIR as Claude gets it; unset for the computer's own login. */
  keychainConfigDir?: string
  /** The environment Claude starts with; this process's own when unset. */
  launchEnv?: () => Promise<NodeJS.ProcessEnv | null>
}

export type ClaudeWindowsEntry =
  /** Claude keeps this login in the file. */
  | { kind: 'off' }
  | { kind: 'found'; contents: string }
  | { kind: 'none' }
  /** Windows refuses the store to Claude too, which then uses the file, as with the switch off. */
  | { kind: 'refused' }
  /** Claude's switch could not be read. */
  | { kind: 'unknown' }
  /** Only Orca can't open the store. */
  | { kind: 'unavailable' }
  /** `broken`: it was read, but is no login, as while Claude rewrites its pieces. */
  | { kind: 'unreadable'; broken: boolean }

/** Reads one fact from a JSON file, once per revision; undefined when it was never readable. */
function factFromFile<T>(
  absent: T,
  pick: (contents: Record<string, unknown>) => T
): (file: string) => Promise<T | undefined> {
  const facts = new BoundedMap<string, { signature: string; value: T }>({ maxEntries: 64 })
  const missing = Symbol()
  async function look(file: string): Promise<T | typeof missing | undefined> {
    const known = facts.get(file)
    let signature: string
    try {
      signature = fileStatSignature(await stat(file, { bigint: true }))
    } catch (error) {
      return isDefinitiveAbsence(error) ? missing : known?.value
    }
    if (known?.signature === signature) {
      return known.value
    }
    const read = await readClaudeStateObjectAsync(file)
    if (read.kind !== 'parsed') {
      return read.kind === 'absent' ? missing : known?.value
    }
    // A file that does not parse may be one Claude is halfway through writing.
    const value = read.value ? pick(read.value) : known ? known.value : absent
    facts.set(file, { signature, value })
    return value
  }
  return async (file) => {
    let seen = await look(file)
    // Replacing a file by rename can make it look missing for a moment.
    for (const waitMs of facts.has(file) ? REWRITE_RETRY_DELAYS_MS : []) {
      if (seen !== missing) {
        break
      }
      await delay(waitMs)
      seen = await look(file)
    }
    if (seen !== missing) {
      return seen
    }
    facts.delete(file)
    return absent
  }
}

const forcedBySettings = factFromFile<string | null>(null, (settings) => {
  const value = asPlainRecord(settings.env)?.[FORCE_SWITCH]
  return typeof value === 'string' ? value : null
})

const switchedOnByClaude = factFromFile(false, (state) => {
  const flags = asPlainRecord(state.cachedGrowthBookFeatures ?? state.cachedFeatureFlags)
  return flags?.[SWITCH] === true
})

/** Whether Claude keeps this folder's login in Windows Credential Manager; undefined when unknown. */
export async function claudeUsesCredentialManager(
  location: ClaudeWindowsLoginLocation,
  configDir: string
): Promise<boolean | undefined> {
  const [user, managed, env] = await Promise.all([
    forcedBySettings(path.join(configDir, 'settings.json')),
    forcedBySettings(claudeManagedSettingsFile()),
    location.launchEnv?.()
  ])
  if ((managed ?? user ?? readEnvironmentVariable(env ?? process.env, FORCE_SWITCH)) === '1') {
    return true
  }
  const stateFile = await resolveClaudeGlobalConfigFileAsync({
    env: { CLAUDE_CONFIG_DIR: location.keychainConfigDir && configDir },
    homeDir: path.dirname(configDir),
    style: path.sep === '\\' ? 'win32' : 'posix'
  })
  return switchedOnByClaude(stateFile)
}

type Credential = Pick<WindowsSecurityAddon, 'readGenericCredentialAsync'>

/** Claude names the entry after CLAUDE_CONFIG_DIR exactly as it is written. */
export const claudeWindowsEntryName = (configDir: string | undefined) =>
  `${claudeKeychainService(configDir)}/${ENTRY_USER}`

function win32Code(error: unknown): number | undefined {
  return error instanceof Error && 'win32Code' in error && typeof error.win32Code === 'number'
    ? error.win32Code
    : undefined
}

export const isRefusedByWindows = (error: unknown) => REFUSED_BY_WINDOWS.has(win32Code(error) ?? 0)

export async function readText(addon: Credential, target: string): Promise<string | null> {
  try {
    const bytes = await addon.readGenericCredentialAsync(target)
    return bytes && Buffer.from(bytes).toString('utf8')
  } catch (error) {
    if (win32Code(error) === ERROR_NOT_FOUND) {
      return null
    }
    throw error
  }
}

/** A large login is base64 text cut into `#0`, `#1`…, listed in `#m`, which wins over a whole entry. */
async function readEntry(addon: Credential, target: string): Promise<string | null> {
  const list = async () => pieceList(await readText(addon, `${target}#m`))
  let pieces = await list()
  if (!pieces) {
    const whole = await readText(addon, target)
    // Claude writes the pieces before it removes the whole entry.
    pieces = whole ? null : await list()
    if (!pieces) {
      return whole || null
    }
  }
  const parts = await Promise.all(
    Array.from({ length: pieces.count }, (_, index) => readText(addon, `${target}#${index}`))
  )
  const text = parts.join('')
  if (text.length !== pieces.length) {
    throw new SyntaxError('The saved Claude login is incomplete.')
  }
  return Buffer.from(text, 'base64').toString('utf8')
}

export function pieceList(text: string | null): { count: number; length: number } | null {
  let list: Record<string, unknown> | null
  try {
    list = asPlainRecord(text && JSON.parse(text))
  } catch {
    return null
  }
  const { n: count, l: length } = list ?? {}
  return typeof count === 'number' &&
    typeof length === 'number' &&
    Number.isInteger(count) &&
    Number.isInteger(length) &&
    count > 0 &&
    count <= MAX_PIECES &&
    length > 0 &&
    length <= count * PIECE_CHARS
    ? { count, length }
    : null
}

/** Claude's login on this Windows computer when Claude keeps it in Credential Manager. Never writes. */
export async function readClaudeWindowsEntry(
  location: ClaudeWindowsLoginLocation = {}
): Promise<ClaudeWindowsEntry> {
  const configDir = location.credentialsFileConfigDir ?? path.join(homedir(), '.claude')
  if (isWslUncPath(configDir)) {
    return { kind: 'off' }
  }
  const on = await claudeUsesCredentialManager(location, configDir)
  if (!on) {
    return { kind: on === undefined ? 'unknown' : 'off' }
  }
  const dir = location.keychainConfigDir
  const asSet = dir && readUserClaudeConfigDirAsSet((await location.launchEnv?.()) ?? process.env)
  return readClaudeWindowsEntryNamed(
    [asSet && path.resolve(asSet.trim()) === dir ? asSet : dir, dir].map(claudeWindowsEntryName)
  )
}

/** The first of these entries that holds a login, whatever Claude's switch says. */
export async function readClaudeWindowsEntryNamed(
  names: readonly string[]
): Promise<ClaudeWindowsEntry> {
  const security = await loadWindowsSecurityAsync()
  if ('error' in security) {
    return { kind: 'unavailable' }
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      for (const name of new Set(names)) {
        const contents = await readEntry(security.addon, name)
        if (contents !== null) {
          JSON.parse(contents)
          return { kind: 'found', contents }
        }
      }
      return { kind: 'none' }
    } catch (error) {
      if (isRefusedByWindows(error)) {
        return { kind: 'refused' }
      }
      const waitMs = REWRITE_RETRY_DELAYS_MS[attempt]
      if (waitMs === undefined) {
        return { kind: 'unreadable', broken: error instanceof SyntaxError }
      }
      await delay(waitMs)
    }
  }
}

/** Changes with the saved entry, `missing` without one; undefined while only the file counts. */
export async function claudeWindowsLoginFingerprint(
  location: ClaudeWindowsLoginLocation
): Promise<string | undefined> {
  if (process.platform !== 'win32') {
    return undefined
  }
  const entry = await readClaudeWindowsEntry(location)
  if (entry.kind === 'found') {
    return `entry:${createHash('sha256').update(entry.contents).digest('hex')}`
  }
  if (entry.kind === 'unreadable') {
    return 'unreadable'
  }
  return entry.kind === 'none' ? 'missing' : undefined
}
