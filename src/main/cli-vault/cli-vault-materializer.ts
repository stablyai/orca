import {
  access,
  chmod,
  constants as fsConstants,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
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

/** Uses RAM-backed `/dev/shm` on Linux when writable so decrypted CLI credentials never hit disk. */
async function chooseEphemeralBaseDir(): Promise<string> {
  if (process.platform === 'linux') {
    try {
      await access('/dev/shm', fsConstants.W_OK | fsConstants.X_OK)
      return '/dev/shm'
    } catch {
      // Fall back to os.tmpdir().
    }
  }
  return os.tmpdir()
}

async function zeroAndRemoveFile(filePath: string): Promise<void> {
  try {
    const info = await stat(filePath)
    if (info.isFile() && info.size > 0 && info.size <= CLI_VAULT_MAX_FILE_BYTES) {
      const handle = await open(filePath, 'r+')
      try {
        await handle.write(Buffer.alloc(info.size, 0), 0, info.size, 0)
        await handle.sync()
      } finally {
        await handle.close()
      }
    }
  } catch {
    // Best-effort zeroing before unlink.
  }
  await rm(filePath, { force: true }).catch(() => undefined)
}

async function shredDirectory(dirPath: string): Promise<void> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name)
      await (entry.isDirectory() ? shredDirectory(full) : zeroAndRemoveFile(full))
    }
  } catch {
    // Continue to rm -rf below.
  }
  await rm(dirPath, { recursive: true, force: true }).catch(() => undefined)
}

export async function collectCredentialFilesFromDir(
  rootDir: string,
  provider: CliVaultProviderId,
  customConfig?: CliVaultCustomConfig
): Promise<CliVaultBundleFiles> {
  const spec = getCliVaultProviderSpec(provider, customConfig)
  const files: CliVaultBundleFiles = {}
  let totalBytes = 0

  try {
    const rootInfo = await stat(rootDir)
    if (rootInfo.isFile()) {
      const baseName = path.basename(rootDir)
      if (isSafeVaultRelativePath(baseName) && rootInfo.size <= CLI_VAULT_MAX_FILE_BYTES) {
        files[baseName] = await readFile(rootDir)
      }
      return files
    }
  } catch {
    return files
  }

  async function walk(currentDir: string, prefixPosix: string): Promise<void> {
    let entries
    try {
      entries = await readdir(currentDir, { withFileTypes: true })
    } catch {
      return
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
      if (entry.isDirectory()) {
        await walk(fullPath, relPosix)
        continue
      }
      if (!entry.isFile() || !spec.shouldSealRelativePath(relPosix)) {
        continue
      }
      if (Object.keys(files).length >= CLI_VAULT_MAX_BUNDLE_FILES) {
        break
      }
      const bytes = await readFile(fullPath)
      if (bytes.byteLength > CLI_VAULT_MAX_FILE_BYTES) {
        continue
      }
      if (totalBytes + bytes.byteLength > CLI_VAULT_MAX_TOTAL_BYTES) {
        break
      }
      totalBytes += bytes.byteLength
      files[relPosix] = bytes
    }
  }

  await walk(rootDir, '')
  return files
}

export async function secureDeleteHostCredentialFiles(
  rootDir: string,
  relPaths: readonly string[]
): Promise<void> {
  try {
    const info = await stat(rootDir)
    if (info.isFile()) {
      await zeroAndRemoveFile(rootDir)
      return
    }
  } catch {
    return
  }
  for (const rel of relPaths) {
    if (!isSafeVaultRelativePath(rel)) {
      continue
    }
    const target = path.join(rootDir, ...rel.split('/'))
    await zeroAndRemoveFile(target)
  }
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
  /** Directory inside `rootDir` where the provider's sealed files live. */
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
  customConfig?: CliVaultCustomConfig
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
      path.posix.basename(subdir) === fileKeys[0]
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
      if (Object.keys(updated).length > 0 && bundlesDiffer(files, updated)) {
        await onRefreshed(updated)
      }
    }
    return result
  } finally {
    await shredDirectory(rootDir)
  }
}
