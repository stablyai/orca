import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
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
  getPendingCliVaultCleanupDirs,
  isErrnoCode,
  openVerifiedSubdirectory,
  readFileBounded,
  readFileBoundedInDir,
  retryPendingCliVaultCleanups,
  shredDirectory,
  sweepOrphanedCliVaultDirs,
  type PinnedDirectory,
  type ShredDirectoryResult
} from './cli-vault-materializer-io'

export {
  secureDeleteHostCredentialFiles,
  type SecureDeleteResult
} from './cli-vault-materializer-shred'

export type CollectCredentialBundleResult =
  | { ok: true; files: CliVaultBundleFiles; sourceKind: 'file' | 'directory' }
  | { ok: false; reason: 'not-found' | 'too-large' | 'read-error'; message: string }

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

  let rootReal: string
  try {
    rootReal = await realpath(rootDir)
  } catch (error) {
    return {
      ok: false,
      reason: 'read-error',
      message: `Could not resolve ${rootDir}: ${String(error)}`
    }
  }

  async function walk(
    currentDir: string,
    prefixPosix: string,
    parentDir?: PinnedDirectory,
    entryName?: string
  ): Promise<Extract<CollectCredentialBundleResult, { ok: false }> | null> {
    const opened = await openVerifiedSubdirectory(currentDir, rootReal, parentDir, entryName)
    if (!opened.ok) {
      return { ok: false, reason: 'read-error', message: opened.message }
    }
    try {
      let entries
      try {
        entries = await readdir(opened.dir.accessDir, { withFileTypes: true })
      } catch (error) {
        return {
          ok: false,
          reason: 'read-error',
          message: `Could not read ${prefixPosix || '.'}: ${String(error)}`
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
        const childTarget = path.join(opened.dir.accessDir, entry.name)
        let childInfo
        try {
          childInfo = await lstat(childTarget)
        } catch (error) {
          if (isErrnoCode(error, 'ENOENT')) {
            continue
          }
          return {
            ok: false,
            reason: 'read-error',
            message: `Could not inspect ${relPosix}: ${String(error)}`
          }
        }
        if (childInfo.isSymbolicLink()) {
          return {
            ok: false,
            reason: 'read-error',
            message: `Refused symlinked entry: ${relPosix}`
          }
        }
        if (childInfo.isDirectory()) {
          const subErr = await walk(childTarget, relPosix, opened.dir, entry.name)
          if (subErr) {
            return subErr
          }
          continue
        }
        if (!childInfo.isFile() || !spec.shouldSealRelativePath(relPosix)) {
          continue
        }
        if (Object.keys(files).length >= CLI_VAULT_MAX_BUNDLE_FILES) {
          return {
            ok: false,
            reason: 'too-large',
            message: `Credential bundle exceeds ${CLI_VAULT_MAX_BUNDLE_FILES} files.`
          }
        }
        const read = await readFileBoundedInDir(opened.dir, entry.name, CLI_VAULT_MAX_FILE_BYTES)
        if (!read.ok) {
          return read
        }
        if (totalBytes + read.bytes.byteLength > CLI_VAULT_MAX_TOTAL_BYTES) {
          return {
            ok: false,
            reason: 'too-large',
            message: `Credential bundle exceeds ${CLI_VAULT_MAX_TOTAL_BYTES} bytes.`
          }
        }
        totalBytes += read.bytes.byteLength
        files[relPosix] = read.bytes
      }
      return null
    } finally {
      await opened.dir.close()
    }
  }

  const walkErr = await walk(rootReal, '')
  if (walkErr) {
    return walkErr
  }
  return { ok: true, files, sourceKind: 'directory' }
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
  rootDir: string
  configDir: string
  env: Record<string, string>
  secretValues: string[]
  ramBacked: boolean
}

let warnedDiskBackedStorage = false
let sweptOrphanDirs = false
const activeMaterializedDirs = new Set<string>()

/** Unseals a CLI credential bundle into a private `0700` ephemeral dir, runs `run`, and shreds it. */
export async function withMaterializedCliBundle<T>(
  provider: CliVaultProviderId,
  files: CliVaultBundleFiles,
  run: (ctx: MaterializedCliContext) => Promise<T>,
  onRefreshed?: (updatedFiles: CliVaultBundleFiles) => Promise<void>,
  customConfig?: CliVaultCustomConfig,
  onRefreshError?: (message: string) => void,
  onCleanupError?: (result: ShredDirectoryResult) => void
): Promise<T> {
  const { dir: baseDir, ramBacked } = await chooseEphemeralBaseDir()
  if (getPendingCliVaultCleanupDirs().length > 0) {
    void retryPendingCliVaultCleanups()
  }
  if (!sweptOrphanDirs) {
    sweptOrphanDirs = true
    void sweepOrphanedCliVaultDirs([baseDir, os.tmpdir()], activeMaterializedDirs)
  }
  if (!ramBacked && !warnedDiskBackedStorage) {
    warnedDiskBackedStorage = true
    console.warn(
      `[cli-vault] RAM-backed /dev/shm is unavailable; materializing ephemeral CLI credentials in disk-backed temp dir (${baseDir}) with post-run shredding.`
    )
  }
  const rootDir = await mkdtemp(path.join(baseDir, `orca-clivault-${process.pid}-`))
  activeMaterializedDirs.add(rootDir)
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
    const result = await run({ rootDir, configDir: refreshTarget, env, secretValues, ramBacked })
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
    activeMaterializedDirs.delete(rootDir)
    const cleanup = await shredDirectory(rootDir, rootDir)
    if (!cleanup.removed) {
      if (onCleanupError) {
        onCleanupError(cleanup)
      } else {
        console.warn(
          `[cli-vault] Ephemeral credential directory could not be fully removed (${cleanup.dirPath}): ${cleanup.error ?? 'unknown error'}`
        )
      }
    }
  }
}
