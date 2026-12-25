import { open, realpath, stat } from 'node:fs/promises'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { resolveExecutableCommandAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { normalizePathEntry } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { readLocalFilePrefix } from '../../filesystem/local-file-io/local-regular-file-read'

const SHIM_DIR = /[\\/](?:shims|(?:\.?volta|\.proto|aquaproj-aqua|\.hermit)[\\/]bin)[\\/]/i
const SHIM_MANAGER_BASENAME =
  /^(?:mise|rtx|asdf|volta-shim|proto-shim|aqua|aqua-proxy|anyenv|nodenv|pyenv|rbenv|fnm|hermit|vfox|devbox|flox|direnv|pkgx|pixi|shim)(?:\.exe)?$/i

function isMissingPathError(error: unknown) {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

async function hasShimSidecar(filePath: string) {
  const dir = dirname(filePath)
  const base = basename(filePath)
  const stem = base.replace(/\.exe$/i, '')
  const pnpmTargets =
    stem === base
      ? [`.pnpm-shim-v1-${base}-target`]
      : [`.pnpm-shim-v1-${stem}-target`, `.pnpm-shim-v1-${base}-target`]
  for (const name of pnpmTargets) {
    try {
      await stat(join(dir, name))
      return true
    } catch (error) {
      if (!isMissingPathError(error)) {
        return true
      }
    }
  }
  if (stem === base) {
    return false
  }
  for (const ext of ['.shim', '.bunx']) {
    try {
      const info = await stat(join(dir, `${stem}${ext}`))
      if (info.isFile() && info.size > 0) {
        return true
      }
    } catch (error) {
      if (!isMissingPathError(error)) {
        return true
      }
    }
  }
  return false
}

async function isShimLauncher(commandPath: string, binaryPath: string) {
  if (
    SHIM_DIR.test(commandPath) ||
    SHIM_DIR.test(binaryPath) ||
    SHIM_MANAGER_BASENAME.test(basename(commandPath)) ||
    SHIM_MANAGER_BASENAME.test(basename(binaryPath))
  ) {
    return true
  }
  if (await hasShimSidecar(binaryPath)) {
    return true
  }
  return commandPath !== binaryPath && (await hasShimSidecar(commandPath))
}

export async function resolveAgyBinary(command: string, pathEnv: string, signal?: AbortSignal) {
  const path = await resolveExecutableCommandAsync(command, {
    pathEnv: pathEnv
      .split(delimiter)
      .map((entry) => normalizePathEntry(process.platform, entry))
      .filter(isAbsolute)
      .join(delimiter),
    installDirAllowed: () => false,
    signal
  })
  if (!path) {
    return null
  }
  const binaryPath = await realpath(path)
  const info = await stat(binaryPath, { bigint: true })
  const generation = [binaryPath, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(
    '\0'
  )
  const cacheable = !(await isShimLauncher(path, binaryPath))
  return { binaryPath, generation, cacheable }
}

// A script can strip directory arguments and still forward --version and --help.
export async function isNativeExecutable(path: string) {
  const file = await open(path, 'r')
  try {
    const magic = (await readLocalFilePrefix(file, 4)).toString('hex')
    if (process.platform === 'win32') {
      return /\.exe$/i.test(path) && magic.startsWith('4d5a')
    }
    if (process.platform === 'darwin') {
      return ['cffaedfe', 'cafebabe', 'cafebabf'].includes(magic)
    }
    return magic === '7f454c46'
  } finally {
    await file.close()
  }
}
