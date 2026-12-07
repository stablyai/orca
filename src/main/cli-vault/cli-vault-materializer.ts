import { chmod, lstat, mkdir, mkdtemp, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  CLI_VAULT_MAX_BUNDLE_FILES,
  CLI_VAULT_MAX_FILE_BYTES,
  CLI_VAULT_MAX_TOTAL_BYTES,
  type CliVaultCustomConfig,
  type CliVaultProviderId
} from '../../shared/cli-vault/cli-vault-types'
import {
  getCliVaultProviderSpec,
  materializedSubdirForProvider
} from '../../shared/cli-vault/cli-vault-providers'
import { extractSecretsFromCredentialBytes } from '../../shared/cli-vault/cli-vault-secret-extract'
import { isSafeVaultRelativePath, type CliVaultBundleFiles } from './cli-vault-file'
import {
  chooseEphemeralBaseDir,
  isErrnoCode,
  isPathWithinBase,
  readFileBounded,
  shredDirectory,
  zeroAndRemoveFile
} from './cli-vault-materializer-io'

export type CollectCredentialBundleResult =
  | { ok: true; files: CliVaultBundleFiles; sourceKind: 'file' | 'directory' }
  | { ok: false; reason: 'not-found' | 'too-large' | 'read-error'; message: string }

export type SecureDeleteResult = {
  removedAll: boolean
  remainingPaths: string[]
}

export async function collectCredentialFilesFromDir(
  rootDir: string,
  provider: CliVaultProviderId,
  customConfig?: CliVaultCustomConfig
): Promise<CollectCredentialBundleResult> {
  const spec = getCliVaultProviderSpec(provider, customConfig)
  const files: CliVaultBundleFiles = {}
  let totalBytes = 0

  let rootInfo
  try {
    rootInfo = await stat(rootDir)
  } catch (error) {
    return isErrnoCode(error, 'ENOENT')
      ? { ok: false, reason: 'not-found', message: `Credential path ${rootDir} does not exist.` }
      : {
          ok: false,
          reason: 'read-error',
          message: `Could not access credential path ${rootDir}: ${String(error)}`
        }
  }

  if (rootInfo.isFile()) {
    const baseName = path.basename(rootDir)
    if (!isSafeVaultRelativePath(baseName)) {
      return {
        ok: false,
        reason: 'read-error',
        message: `Unsafe credential file name: ${baseName}`
      }
    }
    const read = await readFileBounded(rootDir, CLI_VAULT_MAX_FILE_BYTES)
    if (!read.ok) {
      return read
    }
    files[baseName] = read.bytes
    return { ok: true, files, sourceKind: 'file' }
  }

  async function walk(
    currentDir: string,
    prefixPosix: string
  ): Promise<Extract<CollectCredentialBundleResult, { ok: false }> | null> {
    let entries
    try {
      entries = await readdir(currentDir, { withFileTypes: true })
    } catch (error) {
      return {
        ok: false,
        reason: 'read-error',
        message: `Could not read credential directory ${prefixPosix || '.'}: ${String(error)}`
      }
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue
      }
      const relPosix = prefixPosix ? `${prefixPosix}/${entry.name}` : entry.name
      if (!isSafeVaultRelativePath(relPosix)) {
        continue
      }
      const fullPath = path.join(currentDir, entry.name)
      if (!isPathWithinBase(fullPath, rootDir)) {
        continue
      }
      if (entry.isDirectory()) {
        const subErr = await walk(fullPath, relPosix)
        if (subErr) {
          return subErr
        }
        continue
      }
      if (!entry.isFile() || !spec.shouldSealRelativePath(relPosix)) {
        continue
      }
      if (Object.keys(files).length >= CLI_VAULT_MAX_BUNDLE_FILES) {
        return {
          ok: false,
          reason: 'too-large',
          message: `Credential bundle exceeds maximum of ${CLI_VAULT_MAX_BUNDLE_FILES} files.`
        }
      }
      const read = await readFileBounded(fullPath, CLI_VAULT_MAX_FILE_BYTES)
      if (!read.ok) {
        return read
      }
      if (totalBytes + read.bytes.byteLength > CLI_VAULT_MAX_TOTAL_BYTES) {
        return {
          ok: false,
          reason: 'too-large',
          message: `Credential bundle exceeds maximum total size of ${CLI_VAULT_MAX_TOTAL_BYTES} bytes.`
        }
      }
      totalBytes += read.bytes.byteLength
      files[relPosix] = read.bytes
    }
    return null
  }

  const walkErr = await walk(rootDir, '')
  if (walkErr) {
    return walkErr
  }
  return { ok: true, files, sourceKind: 'directory' }
}

export async function secureDeleteHostCredentialFiles(
  rootDir: string,
  relPaths: readonly string[]
): Promise<SecureDeleteResult> {
  let info
  try {
    info = await lstat(rootDir)
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      return { removedAll: true, remainingPaths: [] }
    }
    return { removedAll: false, remainingPaths: [rootDir] }
  }
  if (info.isFile() || info.isSymbolicLink()) {
    const removed = await zeroAndRemoveFile(rootDir, path.dirname(rootDir))
    return { removedAll: removed, remainingPaths: removed ? [] : [rootDir] }
  }
  const remainingPaths: string[] = []
  for (const rel of relPaths) {
    if (!isSafeVaultRelativePath(rel)) {
      continue
    }
    const target = path.join(rootDir, ...rel.split('/'))
    const removed = await zeroAndRemoveFile(target, rootDir)
    if (!removed) {
      remainingPaths.push(rel)
    }
  }
  return { removedAll: remainingPaths.length === 0, remainingPaths }
}

export function extractAllSecretsFromBundle(files: CliVaultBundleFiles): string[] {
  const out = new Set<string>()
  for (const bytes of Object.values(files)) {
    for (const secret of extractSecretsFromCredentialBytes(bytes)) {
      out.add(secret)
    }
  }
  return [...out]
}

export function bundlesDiffer(before: CliVaultBundleFiles, after: CliVaultBundleFiles): boolean {
  const beforeKeys = Object.keys(before).sort()
  const afterKeys = Object.keys(after).sort()
  if (beforeKeys.length !== afterKeys.length) {
    return true
  }
  for (let i = 0; i < beforeKeys.length; i += 1) {
    const key = beforeKeys[i]!
    if (key !== afterKeys[i]) {
      return true
    }
    if (!before[key]!.equals(after[key]!)) {
      return true
    }
  }
  return false
}

export type MaterializedCliContext = {
  /** Root ephemeral directory passed to `provider.buildIsolatedEnv`. */
  rootDir: string
  /** Directory or file path inside `rootDir` where the provider's sealed files live. */
  configDir: string
  /** Isolated environment variables for the CLI process. */
  env: Record<string, string>
  /** Extracted raw secret strings for registration & output scrubbing. */
  secretValues: string[]
}

/**
 * Unseals a CLI credential bundle into a private `0700` ephemeral directory (in `/dev/shm` on Linux),
 * invokes `run`, captures any refreshed OAuth/session files written by the CLI, and securely shreds
 * the ephemeral directory in `finally`.
 */
export async function withMaterializedCliBundle<T>(
  provider: CliVaultProviderId,
  files: CliVaultBundleFiles,
  run: (ctx: MaterializedCliContext) => Promise<T>,
  onRefreshed?: (updatedFiles: CliVaultBundleFiles) => Promise<void>,
  customConfig?: CliVaultCustomConfig,
  onRefreshError?: (message: string) => void
): Promise<T> {
  const baseDir = await chooseEphemeralBaseDir()
  const rootDir = await mkdtemp(path.join(baseDir, 'orca-clivault-'))
  try {
    if (process.platform !== 'win32') {
      await chmod(rootDir, 0o700)
    }
    const subdir = materializedSubdirForProvider(provider, customConfig)
    const fileKeys = Object.keys(files)
    const isSingleHomeFile =
      provider === 'custom' &&
      Boolean(subdir) &&
      fileKeys.length === 1 &&
      (customConfig?.sourceKind === 'file' ||
        (customConfig?.sourceKind === undefined && path.posix.basename(subdir) === fileKeys[0]))
    const configDir = isSingleHomeFile
      ? path.join(
          rootDir,
          ...path.posix
            .dirname(subdir)
            .split('/')
            .filter((s) => s && s !== '.')
        )
      : subdir
        ? path.join(rootDir, ...subdir.split('/'))
        : rootDir
    if (configDir !== rootDir) {
      await mkdir(configDir, { recursive: true, mode: 0o700 })
    }
    for (const [relPath, bytes] of Object.entries(files)) {
      if (!isSafeVaultRelativePath(relPath)) {
        continue
      }
      const target = path.join(configDir, ...relPath.split('/'))
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
      await writeFile(target, bytes, { mode: 0o600 })
    }
    const spec = getCliVaultProviderSpec(provider, customConfig)
    const env = spec.buildIsolatedEnv(rootDir, process.platform)
    const secretValues = extractAllSecretsFromBundle(files)
    const refreshTarget = isSingleHomeFile ? path.join(configDir, fileKeys[0]!) : configDir
    const result = await run({ rootDir, configDir: refreshTarget, env, secretValues })
    if (onRefreshed) {
      const updated = await collectCredentialFilesFromDir(refreshTarget, provider, customConfig)
      if (!updated.ok) {
        onRefreshError?.(updated.message)
      } else if (Object.keys(updated.files).length > 0 && bundlesDiffer(files, updated.files)) {
        await onRefreshed(updated.files)
      }
    }
    return result
  } finally {
    await shredDirectory(rootDir, rootDir)
  }
}
