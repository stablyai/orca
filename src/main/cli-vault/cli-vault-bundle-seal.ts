import {
  apiKeyLocalDay,
  apiKeyUsesToday,
  isApiKeyDailyLimit
} from '../../shared/api-keys/api-key-use-limits'
import { normalizeVaultScope, type VaultScope } from '../../shared/agent-secrets/vault-scope'
import {
  CLI_VAULT_DEFAULT_DAILY_LIMIT,
  CLI_VAULT_MAX_BUNDLE_FILES,
  CLI_VAULT_MAX_FILE_BYTES,
  CLI_VAULT_MAX_TOTAL_BYTES,
  validateCliVaultCustomConfig,
  validateCliVaultProfileName,
  type CliVaultEntry,
  type CliVaultStoreResult,
  type CliVaultUpdateInput,
  type CliVaultUpsertBundleInput
} from '../../shared/cli-vault/cli-vault-types'
import {
  isSafeVaultRelativePath,
  sealCliVaultFileBytes,
  unsealCliVaultFileBytes,
  type CliVaultBundleFiles
} from './cli-vault-file'

/** Rejects malformed restricted scopes instead of silently widening them to Global. */
export function validateCliVaultScopeInput(
  raw: unknown
): CliVaultStoreResult<VaultScope | undefined> {
  if (raw === undefined || raw === null) {
    return { ok: true, value: undefined }
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'invalid', message: 'Invalid profile scope.' }
  }
  const kind = (raw as Record<string, unknown>).kind
  if (kind === 'global') {
    return { ok: true, value: { kind: 'global' } }
  }
  if (kind === 'project') {
    const normalized = normalizeVaultScope(raw)
    return normalized.kind === 'project'
      ? { ok: true, value: normalized }
      : { ok: false, reason: 'invalid', message: 'Project scope requires a valid projectId.' }
  }
  if (kind === 'folder') {
    const normalized = normalizeVaultScope(raw)
    return normalized.kind === 'folder'
      ? { ok: true, value: normalized }
      : {
          ok: false,
          reason: 'invalid',
          message: 'Folder scope requires a valid relative pathScope.'
        }
  }
  return { ok: false, reason: 'invalid', message: 'Invalid profile scope kind.' }
}

export function validateCliVaultMutationBase(input: {
  name: string
  scope?: unknown
  provider?: string
  customConfig?: CliVaultUpsertBundleInput['customConfig']
  validateCustom?: boolean
}): CliVaultStoreResult<{ normalizedName: string; scope: VaultScope | undefined }> {
  const nameError = validateCliVaultProfileName(input.name)
  if (nameError) {
    return { ok: false, reason: 'invalid', message: nameError }
  }
  const scopeRes = validateCliVaultScopeInput(input.scope)
  if (!scopeRes.ok) {
    return scopeRes
  }
  if (input.validateCustom) {
    const customError = validateCliVaultCustomConfig(input.customConfig)
    if (customError) {
      return { ok: false, reason: 'invalid', message: customError }
    }
  }
  return { ok: true, value: { normalizedName: input.name.trim(), scope: scopeRes.value } }
}

export function unsealCliVaultBundle(
  entryId: string,
  sealedFiles: Record<string, string>
): CliVaultStoreResult<CliVaultBundleFiles> {
  const files: CliVaultBundleFiles = {}
  for (const [relPath, sealed] of Object.entries(sealedFiles)) {
    const plain = unsealCliVaultFileBytes(entryId, relPath, sealed)
    if (!plain.ok) {
      return plain
    }
    files[relPath] = plain.value
  }
  return { ok: true, value: files }
}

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
  at: number,
  validatedScope?: VaultScope
): CliVaultEntry {
  const dailyLimit =
    input.dailyLimit !== undefined && isApiKeyDailyLimit(input.dailyLimit)
      ? input.dailyLimit
      : (existing?.dailyLimit ?? CLI_VAULT_DEFAULT_DAILY_LIMIT)
  const nextScope = input.scope !== undefined ? validatedScope : existing?.scope
  return {
    id,
    name: normalizedName,
    provider: input.provider,
    accountLabel: input.accountLabel.trim() || normalizedName,
    defaultArgs: [...(input.defaultArgs ?? existing?.defaultArgs ?? [])],
    // Preserve an existing profile's accessMode on re-import/re-sign-in so it is never lowered.
    accessMode: existing?.accessMode ?? input.accessMode ?? 'allow-readonly',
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
  at: number,
  validatedScope?: VaultScope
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
  const nextScope = input.scope !== undefined ? validatedScope : current.scope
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

export type CliVaultAdmitPayload = {
  entry: CliVaultEntry
  files: CliVaultBundleFiles
  bundleRevision: number
  count: number
}

export type CliVaultAdmitResult =
  | { ok: true; value: CliVaultAdmitPayload }
  | { ok: false; reason: 'policy-changed'; message: string }
  | { ok: false; reason: 'over-limit'; count: number; limit: number }
  | Extract<CliVaultStoreResult<never>, { ok: false }>

export function prepareAdmittedCliUse(
  entries: readonly CliVaultEntry[],
  bundles: Readonly<Record<string, Record<string, string>>>,
  approvedEntry: CliVaultEntry,
  enforceLimit: boolean,
  isSamePolicy: (before: CliVaultEntry, after: CliVaultEntry) => boolean,
  at: number
):
  | { ok: true; payload: CliVaultAdmitPayload; nextEntries: CliVaultEntry[] }
  | Extract<CliVaultAdmitResult, { ok: false }> {
  const current = entries.find((entry) => entry.id === approvedEntry.id)
  const sealedFiles = current ? bundles[approvedEntry.id] : undefined
  if (!current || !sealedFiles) {
    return { ok: false, reason: 'not-found' }
  }
  if (!isSamePolicy(approvedEntry, current)) {
    return {
      ok: false,
      reason: 'policy-changed',
      message: `Profile "${approvedEntry.name}" changed while authorization was pending. Please retry.`
    }
  }
  const unsealed = unsealCliVaultBundle(current.id, sealedFiles)
  if (!unsealed.ok) {
    return unsealed
  }
  const used = apiKeyUsesToday(current.usage, at)
  if (enforceLimit && current.dailyLimit !== null && used >= current.dailyLimit) {
    return { ok: false, reason: 'over-limit', count: used, limit: current.dailyLimit }
  }
  const usage = { day: apiKeyLocalDay(at), count: used + 1 }
  const nextEntries = entries.map((entry) =>
    entry.id === current.id ? { ...entry, lastUsedAt: at, usage } : entry
  )
  return {
    ok: true,
    nextEntries,
    payload: {
      entry: current,
      files: unsealed.value,
      bundleRevision: current.bundleRevision ?? current.updatedAt,
      count: usage.count
    }
  }
}

export function isSameResyncSourceConfig(
  existing: CliVaultEntry,
  expectedProvider: CliVaultEntry['provider'],
  expectedCustomConfig?: CliVaultEntry['customConfig']
): boolean {
  if (existing.provider !== expectedProvider) {
    return false
  }
  if (expectedProvider !== 'custom') {
    return true
  }
  const cur = existing.customConfig
  return (
    cur?.binary === expectedCustomConfig?.binary &&
    cur?.nativePath === expectedCustomConfig?.nativePath &&
    cur?.configEnvVar === expectedCustomConfig?.configEnvVar &&
    cur?.materializedSubdir === expectedCustomConfig?.materializedSubdir
  )
}
