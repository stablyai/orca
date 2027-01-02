import { removeDirectoryLink } from '../../filesystem/merged-directory-link'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import { readdirSync, statSync, type BigIntStats } from 'node:fs'
import { lstat, readdir, rm, rmdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { resolveClaudeGlobalConfigFile } from '../../claude/configuration/claude-folder-trust-file'
import { resolveClaudeGlobalConfigFileAsync } from '../../claude/configuration/claude-folder-trust-file-async'
import { describeClaudeProfile, readClaudeProfileObject } from '../profiles/claude-profile-paths'
import { claudeProfileHistoryKind } from '../profiles/setup/claude-profile-history'
import { deleteClaudeKeychainCredentials } from '../runtime-auth/keychain-mutations'
import { readClaudeStateObjectAsync } from './claude-state-login'

export { isSameClaudeLogin } from './claude-state-login'

export type ClaudeFolderLogin = {
  email: string
  organizationUuid: string | null
  organizationName: string | null
  claudeUser?: ClaudeManagedAccount['claudeUser']
}

const text = lazyZodSchema(() =>
  z
    .string()
    .transform((value) => value.trim() || null)
    .nullish()
    .catch(null)
)
const oauthAccount = lazyZodSchema(() =>
  z.object({
    accountUuid: text,
    emailAddress: text,
    organizationUuid: text,
    organizationName: text
  })
)

const IO_FAILURE_COOLDOWN_MS = 2_000

export function claudeStateFile(configDir: string | undefined, userHome = homedir()): string {
  return resolveClaudeGlobalConfigFile({
    env: { CLAUDE_CONFIG_DIR: configDir },
    homeDir: userHome,
    style: process.platform === 'win32' ? 'win32' : 'posix',
    stat: (filePath) => {
      try {
        return statSync(filePath, { bigint: true })
      } catch {
        return null
      }
    },
    readDirNames: (dirPath) => {
      try {
        return readdirSync(dirPath)
      } catch (error) {
        return isDefinitiveAbsence(error) ? [] : null
      }
    }
  })
}

/** Same file as claudeStateFile, without blocking main on the legacy-file check. */
export function claudeStateFileAsync(
  configDir: string | undefined,
  userHome = homedir()
): Promise<string> {
  return resolveClaudeGlobalConfigFileAsync({
    env: { CLAUDE_CONFIG_DIR: configDir },
    homeDir: userHome,
    style: process.platform === 'win32' ? 'win32' : 'posix'
  })
}

// Cache large, frequently rewritten state files across account-list refreshes.
// Transient I/O errors cache null only until retryAfter so persistent locks never stall every call.
type CachedLoginEntry = {
  signature: string
  readAt: number
  login: ClaudeFolderLogin | null
  retryAfter?: number
}
const logins = new Map<string, CachedLoginEntry>()
const loginObservations = new Map<string, { generation: number; readers: number }>()
let loginObservationSequence = 0

export function invalidateClaudeFolderLoginCache(stateFile: string): void {
  const observation = loginObservations.get(stateFile)
  if (observation) {
    observation.generation = ++loginObservationSequence
  }
  logins.delete(stateFile)
  pendingLogins.delete(stateFile)
}

function isCacheFresh(entry: CachedLoginEntry, now: number, maxAgeMs: number): boolean {
  return now - entry.readAt < maxAgeMs && (entry.retryAfter === undefined || now < entry.retryAfter)
}

function isSignatureReusable(entry: CachedLoginEntry, signature: string, now: number): boolean {
  return entry.signature === signature && (entry.retryAfter === undefined || now < entry.retryAfter)
}

export function claudeStateLogin(state: Record<string, unknown>): ClaudeFolderLogin | null {
  const parsed = oauthAccount.safeParse(state.oauthAccount)
  const email = parsed.success ? parsed.data.emailAddress : null
  if (!parsed.success || !email) {
    return null
  }
  const { accountUuid: id, organizationUuid = null, organizationName = null } = parsed.data
  return {
    email,
    organizationUuid,
    organizationName,
    ...(id && organizationUuid && { claudeUser: { id, organizationUuid } })
  }
}

/** `maxAgeMs` also skips stat calls while the cached login is fresh. */
export function readClaudeFolderLogin(stateFile: string, maxAgeMs = 0): ClaudeFolderLogin | null {
  const now = Date.now()
  const recent = logins.get(stateFile)
  if (recent && isCacheFresh(recent, now, maxAgeMs)) {
    return recent.login
  }
  const observation = loginObservations.get(stateFile)
  if (observation) {
    observation.generation = ++loginObservationSequence
  }
  pendingLogins.delete(stateFile)
  let stats
  try {
    stats = statSync(stateFile, { bigint: true })
  } catch {
    logins.delete(stateFile)
    return null
  }
  const signature = fileStatSignature(stats)
  if (recent && isSignatureReusable(recent, signature, now)) {
    recent.readAt = now
    return recent.login
  }
  const read = readClaudeProfileObject(stateFile)
  if (read.kind === 'absent') {
    logins.delete(stateFile)
    return null
  }
  const readAt = Date.now()
  if (read.kind === 'unavailable' && read.text === undefined) {
    // I/O failure (e.g. transient Windows lock): cool down briefly instead of poisoning indefinitely.
    logins.set(stateFile, {
      signature,
      readAt,
      login: null,
      retryAfter: readAt + IO_FAILURE_COOLDOWN_MS
    })
    return null
  }
  const login = read.kind === 'present' ? claudeStateLogin(read.value) : null
  logins.set(stateFile, { signature, readAt, login })
  return login
}

type StateLoginReadResult =
  | { kind: 'parsed'; login: ClaudeFolderLogin | null }
  | { kind: 'absent' }
  | { kind: 'io-error' }

// Concurrent chat reads of one state-file revision share a single read and parse.
const pendingLogins = new Map<
  string,
  { signature: string; generation: number; result: Promise<StateLoginReadResult> }
>()

/** Avoid blocking main on state files across WSL shares. */
export async function readClaudeFolderLoginAsync(
  stateFile: string
): Promise<ClaudeFolderLogin | null> {
  const observation = loginObservations.get(stateFile) ?? { generation: 0, readers: 0 }
  loginObservations.set(stateFile, observation)
  observation.readers += 1
  try {
    return await readObservedLogin(stateFile, observation, ++loginObservationSequence)
  } finally {
    observation.readers -= 1
    if (observation.readers === 0) {
      loginObservations.delete(stateFile)
    }
  }
}

async function readObservedLogin(
  stateFile: string,
  observation: { generation: number; readers: number },
  generation: number
): Promise<ClaudeFolderLogin | null> {
  const current = await stat(stateFile, { bigint: true }).catch(() => null)
  if (observation.generation > generation) {
    const pending = pendingLogins.get(stateFile)
    if (pending) {
      const latest = await pending.result
      return latest.kind === 'parsed' ? latest.login : null
    }
    return logins.get(stateFile)?.login ?? null
  }
  observation.generation = generation
  if (!current) {
    logins.delete(stateFile)
    pendingLogins.delete(stateFile)
    return null
  }
  const now = Date.now()
  const signature = fileStatSignature(current)
  const recent = logins.get(stateFile)
  if (recent && isSignatureReusable(recent, signature, now)) {
    pendingLogins.delete(stateFile)
    return recent.login
  }
  const pending = pendingLogins.get(stateFile)
  if (pending?.signature === signature) {
    pending.generation = generation
    const shared = await pending.result
    return shared.kind === 'parsed' ? shared.login : null
  }
  const read = {
    signature,
    generation,
    result: readClaudeStateObjectAsync(stateFile).then((outcome): StateLoginReadResult =>
      outcome.kind === 'parsed'
        ? { kind: 'parsed', login: outcome.value ? claudeStateLogin(outcome.value) : null }
        : outcome
    )
  }
  pendingLogins.set(stateFile, read)
  const outcome = await read.result
  // A read superseded by a newer revision (or a deleted file) must not repopulate the cache.
  if (observation.generation === read.generation && pendingLogins.get(stateFile) === read) {
    pendingLogins.delete(stateFile)
    if (outcome.kind === 'absent') {
      logins.delete(stateFile)
    } else {
      const readAt = Date.now()
      logins.set(
        stateFile,
        outcome.kind === 'parsed'
          ? { signature: read.signature, readAt, login: outcome.login }
          : {
              signature: read.signature,
              readAt,
              login: null,
              retryAfter: readAt + IO_FAILURE_COOLDOWN_MS
            }
      )
    }
  }
  return outcome.kind === 'parsed' ? outcome.login : null
}

/** Removes current profiles only; legacy `claude-accounts/` folders stay untouched. */
export async function removeClaudeAccountFolder(
  dataRoot: string,
  accountId: string,
  keepHistory: boolean,
  sharedHistory?: string
): Promise<'no_private_history' | 'private_history_kept'> {
  const { home } = describeClaudeProfile(dataRoot, accountId, {
    executionHostId: 'local',
    runtime: 'host'
  })
  const folder = dirname(home)
  let failure: unknown
  const failed = (error: unknown) => {
    failure ??= error
  }
  const historyKind = async (name: string, entry: BigIntStats) => {
    const s =
      name === 'history.jsonl' && sharedHistory && entry.isFile() && entry.nlink > 1n
        ? await stat(sharedHistory, { bigint: true }).catch(() => null)
        : null
    return claudeProfileHistoryKind(name, entry, s?.dev === entry.dev && s?.ino === entry.ino)
  }
  await deleteClaudeKeychainCredentials(home, homedir()).catch(failed)

  async function removeSecrets(dir: string): Promise<void> {
    if (dir !== home) {
      await deleteClaudeKeychainCredentials(dir, homedir()).catch(failed)
    }
    const entry = await lstat(dir).catch((error: unknown) => {
      if (!isDefinitiveAbsence(error)) {
        failed(error)
      }
    })
    if (entry?.isDirectory()) {
      for (const file of ['.credentials.json', '.claude.json', '.config.json', 'settings.json']) {
        await remove(join(dir, file))
      }
    }
  }

  // A running Claude reopens its transcript by path. Never descend into links, including junctions.
  async function remove(path: string, inHome = false): Promise<boolean> {
    try {
      const entry = await lstat(path, { bigint: true })
      const kind = inHome ? await historyKind(basename(path), entry) : null
      if (kind === 'private' || (kind === 'link' && keepHistory)) {
        return true
      }
      if (entry.isSymbolicLink()) {
        await removeDirectoryLink(path)
        return false
      }
      if (entry.isDirectory()) {
        let kept = false
        // Remove OAuth and MCP logins before a busy private directory can delay cleanup.
        if (path === folder) {
          await removeSecrets(home)
        }
        const names = await readdir(path)
        if (path === folder) {
          for (const name of names.filter((name) => name.startsWith('.reauth-'))) {
            await removeSecrets(join(folder, name))
          }
        }
        for (const name of names) {
          if (await remove(join(path, name), path === home)) {
            kept = true
          }
        }
        if (kept) {
          return true
        }
        return await rmdir(path).then(
          () => false,
          async (error: unknown) => {
            if (isDefinitiveAbsence(error)) {
              return false
            }
            // Windows can report EPERM/EEXIST for non-empty folders; re-read instead of trusting code.
            const left = await readdir(path).catch((e: unknown) =>
              isDefinitiveAbsence(e) ? null : []
            )
            if (left === null || left.length > 0) {
              return left !== null
            }
            throw error
          }
        )
      }
      await rm(path, { force: true })
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        failed(error)
        return true
      }
    }
    return false
  }

  await remove(folder)
  let privateHistoryKept = false
  for (const name of await readdir(folder).catch((): string[] => [])) {
    const dir = join(folder, name)
    if (
      (name !== 'home' && !name.startsWith('.reauth-')) ||
      !(await lstat(dir).catch(() => null))?.isDirectory()
    ) {
      continue
    }
    for (const item of await readdir(dir).catch((e: unknown): string[] => {
      if (!isDefinitiveAbsence(e)) {
        failed(e)
      }
      return []
    })) {
      if (item.startsWith('.credentials.json.')) {
        if (await remove(join(dir, item))) {
          failed(new Error('The Claude login remains in the account folder.'))
        }
      } else if (item !== '.credentials.json' && dir === home && !privateHistoryKept) {
        const info = await lstat(join(home, item), { bigint: true }).catch(() => null)
        privateHistoryKept = Boolean(info && (await historyKind(item, info)) === 'private')
      }
    }
    await lstat(join(dir, '.credentials.json')).then(
      () => failed(new Error('The Claude login remains in the account folder.')),
      (e: unknown) => !isDefinitiveAbsence(e) && failed(e)
    )
    await rmdir(dir).catch(() => {})
  }
  await rmdir(folder).catch(() => {})
  if (failure) {
    throw failure
  }
  return privateHistoryKept ? 'private_history_kept' : 'no_private_history'
}
