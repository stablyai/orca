/**
 * On-disk sealed CLI credential vault (`orca-cli-vault-v1`).
 * Each profile's index metadata and every credential file are sealed through the host SecretStore
 * (OS keychain / Electron safeStorage), bound to `(kind, entryId, relPath)` so ciphertext copied
 * under another profile or path fails to unseal. Fails closed whenever OS encryption is missing.
 */
import { readFile } from 'node:fs/promises'
import { readBrowserPasswordAgentAccess } from '../../shared/browser/passwords/browser-password-agent-access'
import { normalizeVaultScope } from '../../shared/agent-secrets/vault-scope'
import { isApiKeyDailyLimit, readApiKeyDayUsage } from '../../shared/api-keys/api-key-use-limits'
import {
  CLI_VAULT_DEFAULT_DAILY_LIMIT,
  isCliVaultAccessMode,
  isCliVaultProviderId,
  validateCliVaultCustomConfig,
  type CliVaultCustomConfig,
  type CliVaultEntry,
  type CliVaultStoreFailure,
  type CliVaultStoreResult
} from '../../shared/cli-vault/cli-vault-types'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import {
  browserPasswordProtectionFailure,
  type BrowserPasswordStoreFailure
} from '../browser-passwords/browser-password-vault-file'
import { writeCredentialEnvelope } from '../credentials/credential-file-io'

const FORMAT = 'orca-cli-vault-v1'
const UNREADABLE = 'Saved CLI vault exists but could not be read.'
const UNSEALABLE = 'Saved CLI vault exists but could not be decrypted on this device.'
const ENCRYPTION_UNAVAILABLE = 'OS-backed encryption is unavailable.'

export type CliVaultBundleFiles = Record<string, Buffer>

export type CliVaultState = {
  entries: CliVaultEntry[]
  /** entryId -> (relativePosixPath -> base64 sealed file payload) */
  bundles: Record<string, Record<string, string>>
}

export const EMPTY_CLI_VAULT: CliVaultState = {
  entries: [],
  bundles: {}
}

export function cliVaultUnavailable(message: string): CliVaultStoreFailure {
  return { ok: false, reason: 'unavailable', message }
}

export function isSafeVaultRelativePath(relPath: string): boolean {
  if (!relPath || relPath.length > 512) {
    return false
  }
  if (relPath.includes('\0') || relPath.includes('\\') || relPath.startsWith('/')) {
    return false
  }
  const segments = relPath.split('/')
  return segments.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
}

export function sealCliVaultFileBytes(
  entryId: string,
  relPath: string,
  bytes: Buffer
): CliVaultStoreResult<string> {
  if (!isSafeVaultRelativePath(relPath)) {
    return { ok: false, reason: 'invalid', message: `Invalid vault file path: ${relPath}` }
  }
  try {
    const payload = JSON.stringify(['cli-vault-file', entryId, relPath, bytes.toString('base64')])
    return {
      ok: true,
      value: getSecretStore().encryptString(payload).toString('base64')
    }
  } catch {
    return cliVaultUnavailable(ENCRYPTION_UNAVAILABLE)
  }
}

export function unsealCliVaultFileBytes(
  entryId: string,
  relPath: string,
  sealed: string | undefined
): CliVaultStoreResult<Buffer> {
  if (sealed === undefined) {
    return { ok: false, reason: 'not-found' }
  }
  if (!isSafeVaultRelativePath(relPath)) {
    return cliVaultUnavailable(UNSEALABLE)
  }
  try {
    const payload: unknown = JSON.parse(
      getSecretStore().decryptString(Buffer.from(sealed, 'base64'))
    )
    if (
      Array.isArray(payload) &&
      payload.length === 4 &&
      payload[0] === 'cli-vault-file' &&
      payload[1] === entryId &&
      payload[2] === relPath &&
      typeof payload[3] === 'string'
    ) {
      return { ok: true, value: Buffer.from(payload[3], 'base64') }
    }
  } catch {
    // Falls through to fail closed.
  }
  return cliVaultUnavailable(UNSEALABLE)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readCustomConfig(value: unknown): CliVaultCustomConfig | undefined {
  if (
    !isRecord(value) ||
    typeof value.binary !== 'string' ||
    typeof value.nativePath !== 'string'
  ) {
    return undefined
  }
  const config: CliVaultCustomConfig = {
    binary: value.binary,
    nativePath: value.nativePath,
    ...(typeof value.configEnvVar === 'string' && value.configEnvVar.trim()
      ? { configEnvVar: value.configEnvVar.trim() }
      : {}),
    ...(typeof value.materializedSubdir === 'string' && value.materializedSubdir.trim()
      ? { materializedSubdir: value.materializedSubdir.trim() }
      : {}),
    ...(value.sourceKind === 'file' || value.sourceKind === 'directory'
      ? { sourceKind: value.sourceKind }
      : {}),
    ...(Array.isArray(value.readonlySubcommands)
      ? {
          readonlySubcommands: value.readonlySubcommands.filter(
            (item): item is string => typeof item === 'string' && item.trim().length > 0
          )
        }
      : {}),
    ...(Array.isArray(value.deniedSubcommands)
      ? {
          deniedSubcommands: value.deniedSubcommands.filter(
            (item): item is string => typeof item === 'string' && item.trim().length > 0
          )
        }
      : {})
  }
  return validateCliVaultCustomConfig(config) === null ? config : undefined
}

function readEntry(value: unknown): CliVaultEntry | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    !isCliVaultProviderId(value.provider) ||
    typeof value.accountLabel !== 'string' ||
    !Array.isArray(value.defaultArgs) ||
    !value.defaultArgs.every((arg) => typeof arg === 'string') ||
    !Array.isArray(value.fileNames) ||
    !value.fileNames.every((name) => typeof name === 'string' && isSafeVaultRelativePath(name)) ||
    typeof value.createdAt !== 'number' ||
    typeof value.updatedAt !== 'number' ||
    !(value.lastUsedAt === null || typeof value.lastUsedAt === 'number')
  ) {
    return null
  }
  const accessMode = isCliVaultAccessMode(value.accessMode) ? value.accessMode : 'ask'
  const botAccess = readBrowserPasswordAgentAccess(value.botAccess)
  const customConfig =
    value.provider === 'custom' ? readCustomConfig(value.customConfig) : undefined
  if (value.provider === 'custom' && !customConfig) {
    return null
  }
  const scope = value.scope !== undefined ? normalizeVaultScope(value.scope) : undefined
  return {
    id: value.id,
    name: value.name,
    provider: value.provider,
    accountLabel: value.accountLabel,
    defaultArgs: [...value.defaultArgs],
    accessMode,
    ...(botAccess && botAccess.mode !== 'ask' ? { botAccess } : {}),
    dailyLimit: isApiKeyDailyLimit(value.dailyLimit)
      ? value.dailyLimit
      : CLI_VAULT_DEFAULT_DAILY_LIMIT,
    usage: readApiKeyDayUsage(value.usage),
    fileNames: [...value.fileNames],
    ...(customConfig ? { customConfig } : {}),
    ...(scope && scope.kind !== 'global' ? { scope } : {}),
    ...(typeof value.bundleRevision === 'number' &&
    Number.isInteger(value.bundleRevision) &&
    value.bundleRevision >= 0
      ? { bundleRevision: value.bundleRevision }
      : {}),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    lastUsedAt: value.lastUsedAt
  }
}

function readBundles(value: unknown): Record<string, Record<string, string>> | null {
  if (!isRecord(value)) {
    return null
  }
  const out: Record<string, Record<string, string>> = {}
  for (const [entryId, files] of Object.entries(value)) {
    if (!isRecord(files)) {
      return null
    }
    const sealedFiles: Record<string, string> = {}
    for (const [relPath, sealed] of Object.entries(files)) {
      if (typeof sealed !== 'string' || !isSafeVaultRelativePath(relPath)) {
        return null
      }
      sealedFiles[relPath] = sealed
    }
    out[entryId] = sealedFiles
  }
  return out
}

function parseState(text: string): CliVaultState | null {
  const value: unknown = JSON.parse(text)
  if (!isRecord(value) || value.version !== 1 || value.format !== FORMAT) {
    return null
  }
  const bundles = readBundles(value.bundles)
  if (typeof value.index !== 'string' || !bundles) {
    return null
  }
  const index: unknown = JSON.parse(
    getSecretStore().decryptString(Buffer.from(value.index, 'base64'))
  )
  if (!isRecord(index) || !Array.isArray(index.entries)) {
    return null
  }
  const entries = index.entries.map(readEntry)
  return entries.every((entry) => entry !== null) ? { entries, bundles } : null
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

export async function readCliVault(filePath: string): Promise<CliVaultStoreResult<CliVaultState>> {
  let text: string
  try {
    text = await readFile(filePath, 'utf8')
  } catch (error) {
    return isMissingFileError(error)
      ? { ok: true, value: EMPTY_CLI_VAULT }
      : cliVaultUnavailable(UNREADABLE)
  }
  try {
    const state = parseState(text)
    return state ? { ok: true, value: state } : cliVaultUnavailable(UNSEALABLE)
  } catch {
    return cliVaultUnavailable(UNSEALABLE)
  }
}

export async function writeCliVault(
  filePath: string,
  state: CliVaultState
): Promise<CliVaultStoreResult<true>> {
  try {
    const index = getSecretStore()
      .encryptString(JSON.stringify({ entries: state.entries }))
      .toString('base64')
    const persisted = {
      version: 1,
      format: FORMAT,
      index,
      bundles: state.bundles
    }
    await writeCredentialEnvelope(filePath, JSON.stringify(persisted))
    return { ok: true, value: true }
  } catch (error) {
    return cliVaultUnavailable(`Could not save CLI vault: ${String(error)}`)
  }
}

export function cliVaultFailureMessage(
  result: CliVaultStoreFailure | BrowserPasswordStoreFailure
): string {
  return 'message' in result ? result.message : 'Saved CLI vault could not be read.'
}

export type CliVaultFileHandle = {
  read: () => Promise<CliVaultStoreResult<CliVaultState>>
  write: (state: CliVaultState) => Promise<CliVaultStoreResult<true>>
}

function protectionFailure(): CliVaultStoreFailure | null {
  const failure = browserPasswordProtectionFailure()
  return failure ? cliVaultUnavailable(cliVaultFailureMessage(failure)) : null
}

export function cliVaultFile(filePath: string): CliVaultFileHandle {
  return {
    read: async () => protectionFailure() ?? readCliVault(filePath),
    write: async (state) => protectionFailure() ?? writeCliVault(filePath, state)
  }
}
