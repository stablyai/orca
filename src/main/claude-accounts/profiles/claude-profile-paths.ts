import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync } from 'node:fs'
import * as hostPath from 'node:path'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import { ClaudeProfileSurfaceError } from './claude-profile-report'
import { isPlainRecord } from '../../../shared/validation/plain-record'

/** Caller-relative `executionHostId` routes calls but must not be persisted. */
export type ClaudeProfileTarget =
  | { executionHostId: ExecutionHostId; runtime: 'host' }
  | { executionHostId: ExecutionHostId; runtime: 'wsl'; distro: string }

export type ClaudeProfileDescriptor = {
  version: 1
  accountId: string
  target: ClaudeProfileTarget
  home: string
}

export type ClaudeProfileRead<T> =
  | { kind: 'present'; value: T }
  | { kind: 'absent' }
  // `text` is set when the file was read but did not parse.
  | { kind: 'unavailable'; error: unknown; text?: string }

export function readClaudeProfileObject(file: string): ClaudeProfileRead<Record<string, unknown>> {
  let text: string | undefined
  try {
    text = readFileSync(file, 'utf8')
    const value: unknown = parseJsonWithoutByteOrderMark(text)
    if (!isPlainRecord(value)) {
      throw new Error('Expected a profile JSON object')
    }
    return { kind: 'present', value }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { kind: 'absent' } : { kind: 'unavailable', error, text }
  }
}

/** Use execution-host paths; pass the same normalized home at login and launch for Keychain identity. */
export function describeClaudeProfile(
  dataRoot: string,
  accountId: string,
  target: ClaudeProfileTarget
): ClaudeProfileDescriptor {
  const path = target.runtime === 'wsl' ? hostPath.posix : hostPath
  if (!path.isAbsolute(dataRoot) || !/^[a-zA-Z0-9_-]+$/.test(accountId)) {
    throw new Error('Invalid Claude profile location')
  }
  if (!target.executionHostId || (target.runtime === 'wsl' && !target.distro)) {
    throw new Error('Claude profile requires an execution target')
  }
  return {
    version: 1,
    accountId,
    target,
    home: path.join(dataRoot, 'claude-profiles', accountId, 'home')
  }
}

// Persist host-local identity in a stable key order for comparison.
function ownershipRecord(
  version: unknown,
  accountId: unknown,
  runtime: unknown,
  distro: unknown
): string {
  return JSON.stringify({ version, accountId, runtime, distro })
}

function comparableOwnershipRecord(
  version: unknown,
  accountId: unknown,
  runtime: unknown,
  distro: unknown
): string {
  return ownershipRecord(
    version,
    accountId,
    runtime,
    runtime === 'wsl' && typeof distro === 'string' ? distro.trim().toLowerCase() : distro
  )
}

function readOwnershipMarker(file: string): string | null {
  try {
    if (!lstatSync(file).isFile()) {
      throw new ClaudeProfileSurfaceError('invalid-profile', 'Claude profile marker is not a file')
    }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
  const marker = readClaudeProfileObject(file)
  if (marker.kind !== 'present') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Claude profile marker is unreadable')
  }
  const { version, accountId, runtime, distro } = marker.value
  return comparableOwnershipRecord(version, accountId, runtime, distro)
}

/** A project-bound terminal's pointer to its account's home, written once that account's setup
 *  succeeds. Any other content makes the `claude` shell function refuse rather than run on another
 *  account or on history that is not set up yet. */
export function claudeBoundPointerPath(profilesDir: string, accountId: string): string {
  return join(profilesDir, 'bound', accountId)
}

export const CLAUDE_BOUND_POINTER_REFUSED = 'unavailable'

// Setup writes this marker only after completing successfully.
export function claudeProfileMarkerPath(profile: ClaudeProfileDescriptor): string {
  const path = profile.target.runtime === 'wsl' ? hostPath.posix : hostPath
  return path.join(path.dirname(profile.home), 'profile.json')
}

/** Validate ownership before creation; the returned marker writer must run last during setup. */
export function prepareClaudeProfileDirectory(
  dataRoot: string,
  profile: ClaudeProfileDescriptor,
  userHome: string,
  userConfigDir?: string
): () => void {
  let expected: ClaudeProfileDescriptor
  try {
    expected = describeClaudeProfile(dataRoot, profile.accountId, profile.target)
  } catch (error) {
    throw new ClaudeProfileSurfaceError('invalid-profile', String(error))
  }
  if (profile.version !== 1 || profile.home !== expected.home) {
    throw new ClaudeProfileSurfaceError(
      'invalid-profile',
      'Claude profile does not match its account namespace'
    )
  }
  assertClaudeProfileDescendant(dataRoot, profile.home)
  assertOutsideDefaultClaudeHomes(profile.home, userHome, userConfigDir)
  const markerPath = claudeProfileMarkerPath(profile)
  const distro = profile.target.runtime === 'wsl' ? profile.target.distro : undefined
  const record = ownershipRecord(profile.version, profile.accountId, profile.target.runtime, distro)
  const marker = readOwnershipMarker(markerPath)
  if (
    marker !== null &&
    marker !==
      comparableOwnershipRecord(profile.version, profile.accountId, profile.target.runtime, distro)
  ) {
    throw new ClaudeProfileSurfaceError(
      'invalid-profile',
      'Claude profile belongs to another account or target'
    )
  }
  let missingHome = false
  try {
    if (!lstatSync(profile.home).isDirectory()) {
      throw new ClaudeProfileSurfaceError(
        'invalid-profile',
        'Claude profile home is not a directory'
      )
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    missingHome = true
  }
  if (missingHome) {
    if (marker !== null) {
      unlinkSync(markerPath)
    }
    mkdirSync(profile.home, { recursive: true, mode: 0o700 })
  }
  return () => {
    if (marker === null || missingHome) {
      writeFileAtomically(markerPath, `${record}\n`, { mode: 0o600 })
    }
  }
}

function assertClaudeProfileDescendant(root: string, destination: string): void {
  const suffix = relative(resolve(root), resolve(destination))
  if (!suffix || suffix === '..' || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) {
    throw new ClaudeProfileSurfaceError(
      'invalid-profile',
      'Claude profile destination escapes its root'
    )
  }
  // The caller owns root; links below it must not redirect profile writes.
  let cursor = resolve(root)
  for (const part of suffix.split(sep)) {
    cursor = join(cursor, part)
    try {
      if (lstatSync(cursor).isSymbolicLink()) {
        throw new ClaudeProfileSurfaceError(
          'invalid-profile',
          'Claude profile path contains a link'
        )
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }
}

/** Resolve ancestor links and on-disk casing even for paths that do not exist yet. */
function canonicalPath(file: string): string {
  const resolved = resolve(file)
  try {
    return realpathSync.native(resolved)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    const parent = dirname(resolved)
    return parent === resolved ? resolved : join(canonicalPath(parent), basename(resolved))
  }
}

function assertDistinctClaudeProfile(profile: string, defaultHome: string): void {
  const left = canonicalPath(profile)
  const right = canonicalPath(defaultHome)
  for (const [root, destination] of [
    [left, right],
    [right, left]
  ] as const) {
    const suffix = relative(root, destination)
    if (!suffix || (!suffix.startsWith(`..${sep}`) && suffix !== '..' && !isAbsolute(suffix))) {
      throw new ClaudeProfileSurfaceError(
        'invalid-profile',
        'Claude profile and default home must be separate directories'
      )
    }
  }
}

/** Profiles and default homes must not overlap in either direction. */
function assertOutsideDefaultClaudeHomes(
  profileHome: string,
  userHome: string,
  userConfigDir?: string
): void {
  assertDistinctClaudeProfile(profileHome, join(userHome, '.claude'))
  assertDistinctClaudeProfile(profileHome, join(userHome, '.config', 'claude'))
  if (userConfigDir !== undefined) {
    assertDistinctClaudeProfile(profileHome, userConfigDir)
  }
}

export function readUserClaudeConfigDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  const user = readUserClaudeConfigDirAsSet(env, platform)
  const pathApi = platform === 'win32' ? hostPath.win32 : hostPath.posix
  return user === undefined ? undefined : pathApi.resolve(user.trim())
}

/** Preserve literal spelling for Keychain identity and shell rc comparisons. */
export function readUserClaudeConfigDirAsSet(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  const configDir = readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR', platform)
  if (!configDir?.trim()) {
    return undefined
  }
  const injected = readEnvironmentVariable(env, CLAUDE_INJECTED_CONFIG_DIR_ENV, platform)?.trim()
  const pathApi = platform === 'win32' ? hostPath.win32 : hostPath.posix
  const sameInjected =
    Boolean(injected) &&
    (platform === 'win32'
      ? pathApi.resolve(injected!).toLowerCase() === pathApi.resolve(configDir.trim()).toLowerCase()
      : pathApi.resolve(injected!) === pathApi.resolve(configDir.trim()))
  if (sameInjected) {
    const userDir = readEnvironmentVariable(env, CLAUDE_USER_CONFIG_DIR_ENV, platform)
    return userDir?.trim() ? userDir : undefined
  }
  return configDir
}

export function claudeProfileHomeAccountId(dataRoot: string, dir: string): string | undefined {
  const norm = (s: string) => (process.platform === 'win32' ? resolve(s).toLowerCase() : resolve(s))
  const rel =
    isAbsolute(dataRoot) && isAbsolute(dir)
      ? relative(norm(join(dataRoot, 'claude-profiles')), norm(dir))
      : ''
  const [id, leaf, extra] = rel && !isAbsolute(rel) ? rel.split(sep) : []
  return id && id !== '.' && id !== '..' && leaf === 'home' && extra === undefined ? id : undefined
}

export function resolveClaudeDefaultHome(userHome: string, userConfigDir?: string): string {
  return userConfigDir ?? join(userHome, '.claude')
}
