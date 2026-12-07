import {
  CLI_VAULT_MAX_BUNDLE_FILES,
  CLI_VAULT_MAX_FILE_BYTES,
  CLI_VAULT_MAX_TOTAL_BYTES,
  type CliVaultStoreResult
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
