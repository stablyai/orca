import { randomUUID } from 'node:crypto'
import { chmod, readFile, rm, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import {
  WINDOWS_RM_MAX_RETRIES,
  WINDOWS_RM_RETRY_DELAY_MS
} from '../../../shared/file-write/windows-transient-lock-removal'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { resolveLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'
import { runWslClaudeStagingScript } from '../profiles/wsl/claude-profile-wsl-router'
import type { ClaudeAccountFolder } from '../runtime-auth-service'
import {
  decodeKeychainPasswordText,
  deleteClaudeKeychainCredentials,
  readActiveClaudeKeychainCredentialsStrict,
  readClaudeKeychainCredentialsAllSpellings,
  writeActiveClaudeKeychainCredentials
} from '../runtime-auth/keychain'

const CREDENTIALS_FILE = '.credentials.json'
const MISSING_CREDENTIALS_ERROR =
  'Claude login completed, but Orca could not find the new credentials.'

export const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Preserve sibling keys (e.g. `mcpOAuth`) on same-account re-auth; replace wholesale on mismatch. */
function mergeCredentials(existingRaw: string | null, freshRaw: string, preserve: boolean): string {
  if (!preserve || !existingRaw) {
    return freshRaw
  }
  try {
    const existing: unknown = parseJsonWithoutByteOrderMark(existingRaw)
    const fresh: unknown = parseJsonWithoutByteOrderMark(freshRaw)
    if (isPlainRecord(existing) && isPlainRecord(fresh)) {
      return JSON.stringify({ ...existing, ...fresh })
    }
  } catch {
    // Fall back to fresh payload when existing credentials are unparseable.
  }
  return freshRaw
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
    throw error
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

async function transferDarwinCredentials(
  stagingDir: string,
  realDir: string,
  realCredsPath: string,
  mergedFile: string | null,
  prevCreds: Buffer | null,
  preserveExisting: boolean
): Promise<(() => Promise<void>) | null> {
  const stagingKc = await readClaudeKeychainCredentialsAllSpellings(stagingDir)
  const prevKc = await readActiveClaudeKeychainCredentialsStrict(realDir)
    .then((v) => ({ ok: true as const, value: v ? decodeKeychainPasswordText(v) : null }))
    .catch(() => ({ ok: false as const, value: null }))
  if (preserveExisting && !prevKc.ok) {
    throw new Error('Could not read the existing macOS Keychain login before updating it.')
  }
  if (!stagingKc && !mergedFile) {
    return null
  }
  const restoreBoth = async (): Promise<void> => {
    const kcOp = !prevKc.ok
      ? Promise.resolve()
      : prevKc.value
        ? writeActiveClaudeKeychainCredentials(realDir, prevKc.value)
        : deleteClaudeKeychainCredentials(realDir)
    for (const r of await Promise.allSettled([kcOp, restoreSecretFile(realCredsPath, prevCreds)])) {
      if (r.status === 'rejected') {
        console.warn('[claude-accounts] Could not restore previous credentials:', r.reason)
      }
    }
  }
  try {
    if (stagingKc) {
      const merged = mergeCredentials(prevKc.ok ? prevKc.value : null, stagingKc, preserveExisting)
      await writeActiveClaudeKeychainCredentials(realDir, merged)
      await deleteClaudeKeychainCredentials(realDir, undefined, true)
      await restoreSecretFile(realCredsPath, mergedFile ? Buffer.from(mergedFile, 'utf8') : null)
    } else {
      await writeSecretFileAtomically(realCredsPath, Buffer.from(mergedFile!, 'utf8'))
      await deleteClaudeKeychainCredentials(realDir)
    }
  } catch (error) {
    await restoreBoth()
    throw error
  }
  return restoreBoth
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
  const mergedFile = stagingCreds
    ? mergeCredentials(
        prevCreds?.toString('utf8') ?? null,
        stagingCreds.toString('utf8'),
        preserveExisting
      )
    : null

  if (wslDistro) {
    if (!mergedFile) {
      throw new Error(MISSING_CREDENTIALS_ERROR)
    }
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
      mergedFile,
      prevCreds,
      preserveExisting
    )
    if (rollback) {
      return rollback
    }
  } else if (mergedFile) {
    await writeSecretFileAtomically(realCredsPath, Buffer.from(mergedFile, 'utf8'))
    return () => restoreSecretFile(realCredsPath, prevCreds)
  }
  if (await hasSecureStorageOverride()) {
    return async () => {}
  }
  throw new Error(MISSING_CREDENTIALS_ERROR)
}
