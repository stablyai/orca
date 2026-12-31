import { withSignInReason } from '../../telemetry/sign-in-failure'
import { randomUUID } from 'node:crypto'
import { chmod, readFile, rm, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import {
  WINDOWS_RM_MAX_RETRIES,
  WINDOWS_RM_RETRY_DELAY_MS
} from '#shared/file-write/windows-transient-lock-removal'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { resolveLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import { approvalFailure } from '../runtime-auth/keychain-approval-reads'
import { runWslClaudeStagingScript } from '../profiles/wsl/claude-profile-wsl-router'
import type { ClaudeAccountFolder } from '../runtime-auth-service'
import {
  readClaudeKeychainCredentialsAllSpellings,
  snapshotClaudeKeychainCredentials
} from '../runtime-auth/keychain'
import {
  deleteActiveClaudeKeychainCredentials,
  writeActiveClaudeKeychainCredentials
} from '../runtime-auth/keychain-mutations'
import {
  claudeUsesCredentialManager,
  claudeWindowsEntryName,
  readClaudeWindowsEntryNamed
} from '../runtime-auth/claude-windows-credentials'
import { deleteClaudeWindowsEntry } from '../runtime-auth/claude-windows-entry-removal'
import { isPlainRecord } from '#shared/validation/plain-record'

const CREDENTIALS_FILE = '.credentials.json'
const MISSING_CREDENTIALS_ERROR =
  'Claude login completed, but Orca could not find the new credentials.'

/** Preserve sibling keys (e.g. `mcpOAuth`) on same-account re-auth; replace wholesale on mismatch. */
function mergeCredentials(
  existingSources: readonly (string | null)[],
  freshRaw: string,
  preserve: boolean,
  aliases: readonly string[] = []
): string {
  if (!preserve) {
    return freshRaw
  }
  try {
    const fresh: unknown = parseJsonWithoutByteOrderMark(freshRaw)
    if (!isPlainRecord(fresh)) {
      return freshRaw
    }
    const merged: Record<string, unknown> = {}
    let mcpOAuth: Record<string, unknown> | undefined
    const sources = [...aliases, ...existingSources]
    for (const [index, source] of sources.entries()) {
      if (!source) {
        continue
      }
      try {
        const parsed: unknown = parseJsonWithoutByteOrderMark(source)
        if (isPlainRecord(parsed)) {
          // A stale alias may supply a missing MCP token but must never select the Claude login.
          if (index >= aliases.length) {
            Object.assign(merged, parsed)
          }
          if (aliases.length && isPlainRecord(parsed.mcpOAuth)) {
            mcpOAuth = { ...mcpOAuth, ...parsed.mcpOAuth }
          }
        }
      } catch {
        // Ignore unparseable prior store entries and keep the remaining valid keys.
      }
    }
    if (mcpOAuth && (fresh.mcpOAuth === undefined || isPlainRecord(fresh.mcpOAuth))) {
      return JSON.stringify({ ...merged, ...fresh, mcpOAuth: { ...mcpOAuth, ...fresh.mcpOAuth } })
    }
    return Object.keys(merged).length > 0 ? JSON.stringify({ ...merged, ...fresh }) : freshRaw
  } catch {
    return freshRaw
  }
}

const hasSecureStorageOverride = async (): Promise<boolean> =>
  process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR !== undefined ||
  (await resolveLoginShellEnvironment({ cachedOnly: true }).catch(() => null))
    ?.CLAUDE_SECURESTORAGE_CONFIG_DIR !== undefined

const readFileIfPresent = (filePath: string) =>
  readFile(filePath).catch((error) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })

export async function writeSecretFileAtomically(filePath: string, contents: Buffer): Promise<void> {
  const tmpPath = `${filePath}.orca-reauth-${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, contents, { flag: 'wx', mode: 0o600 })
    if (process.platform !== 'win32') {
      await chmod(tmpPath, 0o600)
    }
    await renameFileWithWindowsRetryAsync(tmpPath, filePath)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw withSignInReason(error, 'storage')
  }
}

const restoreSecretFile = (filePath: string, previous: Buffer | null) =>
  previous
    ? writeSecretFileAtomically(filePath, previous)
    : rm(filePath, {
        force: true,
        maxRetries: WINDOWS_RM_MAX_RETRIES,
        retryDelay: WINDOWS_RM_RETRY_DELAY_MS
      })

export const writeGuestSecretFile = (distro: string, linuxPath: string, contents: string) =>
  runWslClaudeStagingScript(
    distro,
    'umask 077 && tmp=$(mktemp -- "$1.orca-reauth.XXXXXX") && { cat > "$tmp" && chmod 600 -- "$tmp" && mv -f -- "$tmp" "$1" || { rm -f -- "$tmp"; exit 1; }; }',
    [linuxPath],
    contents
  )

const tagKeychainApproval = (error: unknown, message?: string): never => {
  const outcome = approvalFailure(error)
  const failure = message ? new Error(message) : error
  throw outcome ? withSignInReason(failure, `keychain_${outcome}`) : failure
}

async function transferDarwinCredentials(
  stagingDir: string,
  realDir: string,
  realCredsPath: string,
  stagingFileRaw: string | null,
  prevCreds: Buffer | null,
  preserveExisting: boolean
): Promise<(() => Promise<void>) | null> {
  const stagingKc = await readClaudeKeychainCredentialsAllSpellings(stagingDir).catch(
    (error: unknown) => tagKeychainApproval(error)
  )
  if (!stagingKc && !stagingFileRaw) {
    return null
  }
  const { entries: previous, active: prevKc } = await snapshotClaudeKeychainCredentials(
    realDir
  ).catch((error: unknown) =>
    tagKeychainApproval(
      error,
      'Could not read the existing macOS Keychain login before updating it.'
    )
  )
  const aliases = [...previous]
    .filter(([dir]) => dir !== realDir)
    .map(([, value]) => value)
    .toReversed()
  const prevFileRaw = prevCreds?.toString('utf8') ?? null
  const touched = new Set<string>()
  let fileTouched = false
  const restoreBoth = async (): Promise<void> => {
    const ops: Promise<unknown>[] = []
    for (const dir of touched) {
      const value = previous.get(dir)
      ops.push(
        value
          ? writeActiveClaudeKeychainCredentials(dir, value)
          : deleteActiveClaudeKeychainCredentials(dir)
      )
    }
    if (fileTouched) {
      ops.push(restoreSecretFile(realCredsPath, prevCreds))
    }
    for (const r of await Promise.allSettled(ops)) {
      if (r.status === 'rejected') {
        console.warn('[claude-accounts] Could not restore previous credentials.')
      }
    }
  }
  try {
    if (stagingKc) {
      const mergedKc = mergeCredentials([prevFileRaw, prevKc], stagingKc, preserveExisting, aliases)
      // A failed write is unclear: restore an item that was there, but never delete a new one.
      if (previous.has(realDir)) {
        touched.add(realDir)
      }
      await writeActiveClaudeKeychainCredentials(realDir, mergedKc, () =>
        touched.add(realDir)
      ).catch((error) => {
        throw withSignInReason(error, 'storage')
      })
    }
    const mergedFile = stagingFileRaw
      ? mergeCredentials([prevKc, prevFileRaw], stagingFileRaw, preserveExisting, aliases)
      : null
    fileTouched = true
    await restoreSecretFile(realCredsPath, mergedFile ? Buffer.from(mergedFile, 'utf8') : null)
    for (const dir of previous.keys()) {
      if (stagingKc && dir === realDir) {
        continue
      }
      touched.add(dir)
      await deleteActiveClaudeKeychainCredentials(dir)
    }
  } catch (error) {
    await restoreBoth()
    throw error
  }
  return restoreBoth
}

/** Claude uses an entry before the file, so the new login goes to the file and the old entry goes away. */
async function transferWindowsCredentials(
  stagingDir: string,
  realDir: string,
  realCredsPath: string,
  stagingFileRaw: string | null,
  prevCreds: Buffer | null,
  preserveExisting: boolean
): Promise<(() => Promise<void>) | null> {
  const staged = await readClaudeWindowsEntryNamed([claudeWindowsEntryName(stagingDir)])
  const fresh = staged.kind === 'found' ? staged.contents : stagingFileRaw
  if (!fresh) {
    return null
  }
  const launchEnv = () => resolveLoginShellEnvironment({ cachedOnly: true }).catch(() => null)
  const [old, usesEntry] = await Promise.all([
    readClaudeWindowsEntryNamed([claudeWindowsEntryName(realDir)]),
    claudeUsesCredentialManager({ keychainConfigDir: realDir, launchEnv }, realDir)
  ])
  const unsure = old.kind === 'unavailable' || (old.kind === 'unreadable' && !old.broken)
  if (unsure && usesEntry !== false) {
    // Claude could keep using an old login that Orca can't see.
    throw withSignInReason(new Error(MISSING_CREDENTIALS_ERROR), 'storage')
  }
  const oldEntry = old.kind === 'found' ? old.contents : null
  const oldFile = prevCreds?.toString('utf8') ?? null
  const inUseLast = usesEntry === false ? [oldEntry, oldFile] : [oldFile, oldEntry]
  let entryGone = false
  const restore = () =>
    restoreSecretFile(
      realCredsPath,
      entryGone && oldEntry && usesEntry !== false ? Buffer.from(oldEntry, 'utf8') : prevCreds
    )
  const merged = mergeCredentials(inUseLast, fresh, preserveExisting)
  await writeSecretFileAtomically(realCredsPath, Buffer.from(merged, 'utf8'))
  if (old.kind === 'found' || old.kind === 'unreadable') {
    try {
      await deleteClaudeWindowsEntry(realDir, () => (entryGone = true))
    } catch {
      // With Claude's switch off the entry is not in use, so leaving it changes nothing.
      if (!entryGone && usesEntry !== false) {
        await restore()
        throw withSignInReason(new Error(MISSING_CREDENTIALS_ERROR), 'storage')
      }
      console.warn(
        '[claude-accounts] Could not remove all of the previous Claude login from Windows.'
      )
    }
  }
  return restore
}

/** Copy staged OAuth credentials to `realFolder` and return a rollback closure. */
export async function transferStagedClaudeCredentials(
  stagingFolder: ClaudeAccountFolder,
  realFolder: ClaudeAccountFolder,
  wslDistro: string | null,
  preserveExisting: boolean
): Promise<() => Promise<void>> {
  const realCredsPath = join(realFolder.readPath, CREDENTIALS_FILE)
  const [stagingCreds, prevCreds] = await Promise.all([
    readFileIfPresent(join(stagingFolder.readPath, CREDENTIALS_FILE)),
    readFileIfPresent(realCredsPath)
  ])
  const stagingFileRaw = stagingCreds?.toString('utf8') ?? null

  if (wslDistro) {
    if (!stagingFileRaw) {
      throw new Error(MISSING_CREDENTIALS_ERROR)
    }
    const mergedFile = mergeCredentials(
      [prevCreds?.toString('utf8') ?? null],
      stagingFileRaw,
      preserveExisting
    )
    const guestCreds = posix.join(realFolder.configDir, CREDENTIALS_FILE)
    await writeGuestSecretFile(wslDistro, guestCreds, mergedFile)
    return () =>
      prevCreds
        ? writeGuestSecretFile(wslDistro, guestCreds, prevCreds.toString('utf8'))
        : runWslClaudeStagingScript(wslDistro, 'rm -f -- "$1"', [guestCreds])
  }
  if (process.platform === 'darwin') {
    const rollback = await transferDarwinCredentials(
      stagingFolder.configDir,
      realFolder.configDir,
      realCredsPath,
      stagingFileRaw,
      prevCreds,
      preserveExisting
    )
    if (rollback) {
      return rollback
    }
  } else if (process.platform === 'win32') {
    const rollback = await transferWindowsCredentials(
      stagingFolder.configDir,
      realFolder.configDir,
      realCredsPath,
      stagingFileRaw,
      prevCreds,
      preserveExisting
    )
    if (rollback) {
      return rollback
    }
  } else if (stagingFileRaw) {
    const mergedFile = mergeCredentials(
      [prevCreds?.toString('utf8') ?? null],
      stagingFileRaw,
      preserveExisting
    )
    await writeSecretFileAtomically(realCredsPath, Buffer.from(mergedFile, 'utf8'))
    return () => restoreSecretFile(realCredsPath, prevCreds)
  }
  if (await hasSecureStorageOverride()) {
    return async () => {}
  }
  throw new Error(MISSING_CREDENTIALS_ERROR)
}
