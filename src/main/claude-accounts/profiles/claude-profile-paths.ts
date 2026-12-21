import { lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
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
import * as pub from '../../filesystem/atomic-file-publication'
import * as mk from './claude-profile-marker'
import { ClaudeProfileSurfaceError } from './claude-profile-report'

export {
  CLAUDE_PROFILE_CLEANUP_VERSION,
  formatProfileMarkerRecord,
  validateProfileMarkerObject
} from './claude-profile-marker'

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
  | { kind: 'present'; value: T; text?: string }
  | { kind: 'absent' }
  // `text` is set when the file was read but did not parse.
  | { kind: 'unavailable'; error: unknown; text?: string }

function isProfileObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readClaudeProfileObject(file: string): ClaudeProfileRead<Record<string, unknown>> {
  let text: string | undefined
  try {
    text = readFileSync(file, 'utf8')
    const value: unknown = parseJsonWithoutByteOrderMark(text)
    if (!isProfileObject(value)) {
      throw new Error('Expected a profile JSON object')
    }
    return { kind: 'present', value, text }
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

export type PreparedClaudeProfile = ((cleanupVersion?: number) => void) & {
  firstSetup: boolean
  cleanupVersion: number | null
  eligibleForCleanup: boolean
  markSetUp: (cleanupVersion?: number) => void
}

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
): PreparedClaudeProfile {
  let expected: ClaudeProfileDescriptor
  try {
    expected = describeClaudeProfile(dataRoot, profile.accountId, profile.target)
  } catch (error) {
    throw mk.err('invalid-profile', String(error))
  }
  mk.req(profile.version === 1 && profile.home === expected.home, 'invalid-profile', 'Mismatch')
  assertClaudeProfileDescendant(dataRoot, profile.home)
  assertOutsideDefaultClaudeHomes(profile.home, userHome, userConfigDir)
  const markerPath = claudeProfileMarkerPath(profile)
  const statNull = (p: string) => {
    try {
      return lstatSync(p, { bigint: true })
    } catch (e) {
      if (isDefinitiveAbsence(e)) {
        return null
      }
      throw e
    }
  }
  const mkDir = (p: string, r = false) => mkdirSync(p, { recursive: r, mode: 0o700 })
  const rd = (file: string) => {
    const st = statNull(file)
    if (!st) {
      return null
    }
    mk.req(mk.isFile(st), 'invalid-profile', 'Claude profile marker is not a file')
    const m = readClaudeProfileObject(file)
    mk.req(m.kind === 'present', 'unreadable', 'Claude profile marker is unreadable')
    return { ...mk.validateProfileMarkerObject(m.value, profile), text: m.text ?? '' }
  }
  const opt = { mode: 0o600, strict: true }
  const [link, unl] = [pub.publishFileWithoutOverwrite, unlinkSync]
  const rm = (p: string, txt: string) => pub.removeFileAtomicallyIfUnchanged(p, txt, opt)
  const ops = { mk: mkDir, st: statNull, rmd: rmdirSync, rd, link, rm, unl }
  const withLock = <T>(run: () => T) => mk.runWithMarkerLock(markerPath, ops, run)
  let [marker, existingHome] = [rd(markerPath), statNull(profile.home)]
  void (statNull(`${markerPath}.held`) && withLock(() => (marker = rd(markerPath))))
  const notDir = 'Claude profile home is not a directory'
  mk.req(!existingHome || mk.isDir(existingHome), 'invalid-profile', notDir)
  const [missingHome, curVer] = [existingHome === null, mk.CLAUDE_PROFILE_CLEANUP_VERSION]
  let keptVersion = (marker?.cleanupVersion ?? 0) > curVer ? marker!.cleanupVersion : null
  if (missingHome && marker !== null && keptVersion === null) {
    withLock(() => {
      for (let i = 0, cur = rd(markerPath); cur !== null; i++, cur = rd(markerPath)) {
        if ((cur.cleanupVersion ?? 0) > curVer) {
          return void (keptVersion = cur.cleanupVersion)
        }
        mk.req(i < 4, 'retained-conflict', 'Claude profile marker kept changing')
        if (rm(markerPath, cur.text)) {
          return
        }
      }
    })
  }
  if (!existingHome) {
    try {
      mkDir(profile.home, true)
    } catch (e) {
      if (mk.errCode(e) !== 'EEXIST') {
        throw e
      }
    }
    assertClaudeProfileDescendant(dataRoot, profile.home)
  }
  const homeSt = existingHome ?? statNull(profile.home)
  mk.req(mk.isDir(homeSt), 'invalid-profile', notDir)
  const [homeId, firstSetup] = [mk.idOf(homeSt), marker === null || missingHome]
  const cleanupVersion = keptVersion ?? (firstSetup ? null : marker!.cleanupVersion)
  const eligibleForCleanup = !firstSetup && cleanupVersion === null
  const put = pub.writeFileAtomicallyIfUnchanged
  const markSetUp = (target?: number): void => {
    const desired = target ?? (firstSetup ? curVer : undefined)
    mk.req(desired === undefined || mk.isValidCleanupVersion(desired), 'invalid-profile', 'Invalid')
    if (!firstSetup && desired === undefined) {
      return
    }
    withLock(() => {
      const cur = statNull(profile.home)
      mk.req(mk.isDir(cur) && mk.idOf(cur) === homeId, 'retained-conflict', 'Home identity changed')
      const text = `${mk.formatProfileMarkerRecord(profile, desired)}\n`
      for (let i = 0; i < 4; i++) {
        const live = rd(markerPath)
        const skip = live && (desired === undefined || (live.cleanupVersion ?? 0) >= desired)
        if (skip || put(markerPath, live?.text ?? null, text, opt)) {
          return
        }
      }
      throw mk.err('retained-conflict', 'Claude profile marker kept changing')
    })
  }
  return Object.assign(markSetUp, { firstSetup, cleanupVersion, eligibleForCleanup, markSetUp })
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
  const defaults = [join(userHome, '.claude'), join(userHome, '.config', 'claude')]
  if (userConfigDir !== undefined) {
    defaults.push(userConfigDir)
  }
  for (const defaultHome of defaults) {
    assertDistinctClaudeProfile(profileHome, defaultHome)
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

export function resolveClaudeDefaultHome(userHome: string, userConfigDir?: string): string {
  return userConfigDir ?? join(userHome, '.claude')
}
