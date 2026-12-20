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
  deleteActiveClaudeKeychainCredentials,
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
function mergeCredentials(
  existingSources: readonly (string | null)[],
  freshRaw: string,
  preserve: boolean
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
    for (const source of existingSources) {
      if (!source) {
        continue
      }
      try {
        const parsed: unknown = parseJsonWithoutByteOrderMark(source)
        if (isPlainRecord(parsed)) {
          Object.assign(merged, parsed)
        }
      } catch {
        // Ignore unparseable prior store entries and keep the remaining valid keys.
      }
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

type CredentialTransfer = {
  rollback: () => Promise<void>
  cleanupAliases?: () => Promise<void>
}

async function transferDarwinCredentials(
  stagingDir: string,
  realDir: string,
  realCredsPath: string,
  stagingFileRaw: string | null,
  prevCreds: Buffer | null,
  preserveExisting: boolean
): Promise<CredentialTransfer | null> {
  const stagingKc = await readClaudeKeychainCredentialsAllSpellings(stagingDir)
  if (!stagingKc && !stagingFileRaw) {
    return null
  }
  const prevKc = await readActiveClaudeKeychainCredentialsStrict(realDir)
    .then((v) => ({ ok: true as const, value: v ? decodeKeychainPasswordText(v) : null }))
    .catch(() => ({ ok: false as const, value: null }))
  if (!prevKc.ok) {
    throw new Error('Could not read the existing macOS Keychain login before updating it.')
  }
  const prevFileRaw = prevCreds?.toString('utf8') ?? null
  let kcTouched = false
  let fileTouched = false
  const restoreBoth = async (): Promise<void> => {
    const ops: Promise<unknown>[] = []
    if (kcTouched) {
      ops.push(
        prevKc.value
          ? writeActiveClaudeKeychainCredentials(realDir, prevKc.value)
          : deleteActiveClaudeKeychainCredentials(realDir)
      )
    }
    if (fileTouched) {
      ops.push(restoreSecretFile(realCredsPath, prevCreds))
    }
    for (const r of await Promise.allSettled(ops)) {
      if (r.status === 'rejected') {
        console.warn('[claude-accounts] Could not restore previous credentials:', r.reason)
      }
    }
  }
  try {
    if (stagingKc) {
      const mergedKc = mergeCredentials([prevFileRaw, prevKc.value], stagingKc, preserveExisting)
      const mergedFile = stagingFileRaw
        ? mergeCredentials([prevKc.value, prevFileRaw], stagingFileRaw, preserveExisting)
        : null
      await writeActiveClaudeKeychainCredentials(realDir, mergedKc, () => {
        kcTouched = true
      })
      fileTouched = true
      await restoreSecretFile(realCredsPath, mergedFile ? Buffer.from(mergedFile, 'utf8') : null)
    } else {
      const mergedFile = mergeCredentials(
        [prevKc.value, prevFileRaw],
        stagingFileRaw!,
        preserveExisting
      )
      fileTouched = true
      await writeSecretFileAtomically(realCredsPath, Buffer.from(mergedFile, 'utf8'))
      kcTouched = true
      await deleteClaudeKeychainCredentials(realDir)
    }
  } catch (error) {
    await restoreBoth()
    throw error
  }
  return {
    rollback: restoreBoth,
    cleanupAliases: stagingKc
      ? () => deleteClaudeKeychainCredentials(realDir, undefined, true)
      : undefined
  }
}

export async function transferStagedClaudeCredentials(
  stagingFolder: ClaudeAccountFolder,
  realFolder: ClaudeAccountFolder,
  wslDistro: string | null,
  preserveExisting: boolean
): Promise<CredentialTransfer> {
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
    return {
      rollback: () =>
        prevCreds
          ? writeGuestSecretFile(wslDistro, guestCreds, prevCreds.toString('utf8'))
          : runWslClaudeStagingScript(wslDistro, 'rm -f -- "$1"', [guestCreds])
    }
  }
  if (process.platform === 'darwin') {
    const transfer = await transferDarwinCredentials(
      stagingFolder.configDir,
      realFolder.configDir,
      realCredsPath,
      stagingFileRaw,
      prevCreds,
      preserveExisting
    )
    if (transfer) {
      return transfer
    }
  } else if (stagingFileRaw) {
    const mergedFile = mergeCredentials(
      [prevCreds?.toString('utf8') ?? null],
      stagingFileRaw,
      preserveExisting
    )
    await writeSecretFileAtomically(realCredsPath, Buffer.from(mergedFile, 'utf8'))
    return { rollback: () => restoreSecretFile(realCredsPath, prevCreds) }
  }
  if (await hasSecureStorageOverride()) {
    return { rollback: async () => {} }
  }
  throw new Error(MISSING_CREDENTIALS_ERROR)
}
