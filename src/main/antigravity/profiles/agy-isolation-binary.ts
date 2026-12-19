import { open, realpath, stat } from 'node:fs/promises'
import { delimiter, isAbsolute } from 'node:path'
import { resolveExecutableCommandAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { normalizePathEntry } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { readLocalFilePrefix } from '../../filesystem/local-file-io/local-regular-file-read'

// Small native launchers can switch runtimes without changing their own generation.
const MIN_DIRECT_BINARY_SIZE = 16n * 1024n * 1024n
const SHIMS_DIR = /[\\/]shims[\\/]/i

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
  const cacheable =
    info.size >= MIN_DIRECT_BINARY_SIZE && !SHIMS_DIR.test(path) && !SHIMS_DIR.test(binaryPath)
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
