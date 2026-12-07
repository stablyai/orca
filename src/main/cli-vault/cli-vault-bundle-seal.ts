import { isApiKeyDailyLimit } from '../../shared/api-keys/api-key-use-limits'
import { normalizeVaultScope } from '../../shared/agent-secrets/vault-scope'
import {
  CLI_VAULT_DEFAULT_DAILY_LIMIT,
  CLI_VAULT_MAX_BUNDLE_FILES,
  CLI_VAULT_MAX_FILE_BYTES,
  CLI_VAULT_MAX_TOTAL_BYTES,
  type CliVaultEntry,
  type CliVaultStoreResult,
  type CliVaultUpdateInput,
  type CliVaultUpsertBundleInput
} from '../../shared/cli-vault/cli-vault-types'
import {
  isSafeVaultRelativePath,
  sealCliVaultFileBytes,
  type CliVaultBundleFiles
} from './cli-vault-file'

export function sealCliVaultBundle(
  entryId: string,
  files: CliVaultBundleFiles
): CliVaultStoreResult<{ sealed: Record<string, string>; fileNames: string[] }> {
  const entries = Object.entries(files).sort(([a], [b]) => a.localeCompare(b))
  if (entries.length === 0) {
    return { ok: false, reason: 'invalid', message: 'Credential bundle contains no files.' }
  }
  if (entries.length > CLI_VAULT_MAX_BUNDLE_FILES) {
    return {
      ok: false,
      reason: 'invalid',
      message: `Credential bundle exceeds ${CLI_VAULT_MAX_BUNDLE_FILES} files.`
    }
  }
  let totalBytes = 0
  const sealed: Record<string, string> = {}
  const fileNames: string[] = []
  for (const [relPath, bytes] of entries) {
    if (!isSafeVaultRelativePath(relPath)) {
      return { ok: false, reason: 'invalid', message: `Unsafe file path in bundle: ${relPath}` }
    }
    if (bytes.byteLength > CLI_VAULT_MAX_FILE_BYTES) {
      return {
        ok: false,
        reason: 'invalid',
        message: `File ${relPath} exceeds maximum size of ${CLI_VAULT_MAX_FILE_BYTES} bytes.`
      }
    }
    totalBytes += bytes.byteLength
    if (totalBytes > CLI_VAULT_MAX_TOTAL_BYTES) {
      return {
        ok: false,
        reason: 'invalid',
        message: `Total credential bundle size exceeds ${CLI_VAULT_MAX_TOTAL_BYTES} bytes.`
      }
    }
    const encrypted = sealCliVaultFileBytes(entryId, relPath, bytes)
    if (!encrypted.ok) {
      return encrypted
    }
    sealed[relPath] = encrypted.value
    fileNames.push(relPath)
  }
  return { ok: true, value: { sealed, fileNames } }
}

export function buildUpsertedCliVaultEntry(
  id: string,
  normalizedName: string,
  input: CliVaultUpsertBundleInput,
  existing: CliVaultEntry | undefined,
  fileNames: string[],
  at: number
): CliVaultEntry {
  const dailyLimit =
    input.dailyLimit !== undefined && isApiKeyDailyLimit(input.dailyLimit)
      ? input.dailyLimit
      : (existing?.dailyLimit ?? CLI_VAULT_DEFAULT_DAILY_LIMIT)
  const nextScope = input.scope !== undefined ? normalizeVaultScope(input.scope) : existing?.scope
  return {
    id,
    name: normalizedName,
    provider: input.provider,
    accountLabel: input.accountLabel.trim() || normalizedName,
    defaultArgs: [...(input.defaultArgs ?? existing?.defaultArgs ?? [])],
    accessMode: input.accessMode ?? existing?.accessMode ?? 'ask',
    ...(existing?.botAccess ? { botAccess: existing.botAccess } : {}),
    dailyLimit,
    usage: existing?.usage ?? null,
    fileNames,
    ...(input.provider === 'custom' && input.customConfig
      ? { customConfig: input.customConfig }
      : {}),
    ...(nextScope && nextScope.kind !== 'global' ? { scope: nextScope } : {}),
    bundleRevision: (existing?.bundleRevision ?? 0) + 1,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
    lastUsedAt: existing?.lastUsedAt ?? null
  }
}

export function buildUpdatedCliVaultEntry(
  current: CliVaultEntry,
  normalizedName: string,
  input: CliVaultUpdateInput,
  at: number
): CliVaultEntry {
  const nextCustomConfig =
    current.provider === 'custom'
      ? input.customConfig
        ? {
            ...input.customConfig,
            ...(input.customConfig.sourceKind === undefined && current.customConfig?.sourceKind
              ? { sourceKind: current.customConfig.sourceKind }
              : {})
          }
        : current.customConfig
      : undefined
  const nextScope = input.scope !== undefined ? normalizeVaultScope(input.scope) : current.scope
  const entry: CliVaultEntry = {
    ...current,
    name: normalizedName,
    accountLabel: input.accountLabel?.trim() || current.accountLabel,
    defaultArgs: input.defaultArgs ? [...input.defaultArgs] : current.defaultArgs,
    accessMode: input.accessMode,
    ...(input.botAccess && input.botAccess.mode !== 'ask' ? { botAccess: input.botAccess } : {}),
    dailyLimit: isApiKeyDailyLimit(input.dailyLimit) ? input.dailyLimit : current.dailyLimit,
    ...(nextCustomConfig ? { customConfig: nextCustomConfig } : {}),
    updatedAt: at
  }
  if (nextScope && nextScope.kind !== 'global') {
    entry.scope = nextScope
  } else {
    delete entry.scope
  }
  if (!input.botAccess || input.botAccess.mode === 'ask') {
    delete entry.botAccess
  }
  return entry
}
