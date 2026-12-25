import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type { DeveloperPermissionStatus } from '../../shared/app-lifecycle/permissions/developer-permissions-types'

type ReadProbe = (filePath: string) => Promise<void>

const SYSTEM_TCC_DB_PATH = '/Library/Application Support/com.apple.TCC/TCC.db'

async function readProbeByte(filePath: string): Promise<void> {
  const handle = await open(filePath, 'r')
  try {
    const { bytesRead } = await handle.read(Buffer.alloc(1), 0, 1, 0)
    if (bytesRead < 1) {
      throw new Error('Empty TCC probe target')
    }
  } finally {
    await handle.close()
  }
}

function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

async function probeDatabasePath(
  databasePath: string,
  readProbe: ReadProbe,
  treatEaccesAsDenied: boolean
): Promise<{ status: DeveloperPermissionStatus; missing: boolean }> {
  try {
    await readProbe(databasePath)
    return { status: 'granted', missing: false }
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EPERM' || (treatEaccesAsDenied && code === 'EACCES')) {
      return { status: 'denied', missing: false }
    }
    return { status: 'unknown', missing: code === 'ENOENT' || code === 'ENOTDIR' }
  }
}

export async function probeMacosFullDiskAccess({
  homeDirectory = homedir(),
  readProbe = readProbeByte
}: {
  homeDirectory?: string
  readProbe?: ReadProbe
} = {}): Promise<DeveloperPermissionStatus> {
  if (homeDirectory && isAbsolute(homeDirectory)) {
    const userDatabasePath = join(
      homeDirectory,
      'Library',
      'Application Support',
      'com.apple.TCC',
      'TCC.db'
    )
    if (resolve(userDatabasePath) !== resolve(SYSTEM_TCC_DB_PATH)) {
      const userResult = await probeDatabasePath(userDatabasePath, readProbe, true)
      if (!userResult.missing) {
        return userResult.status
      }
    }
  }
  // Fresh macOS accounts (and macOS 27) may lack ~/Library/.../TCC.db; only EPERM proves TCC denial on the root-owned system DB.
  return (await probeDatabasePath(SYSTEM_TCC_DB_PATH, readProbe, false)).status
}

export async function getMacosFullDiskAccessStatus(): Promise<DeveloperPermissionStatus> {
  return process.platform === 'darwin' ? probeMacosFullDiskAccess() : 'unsupported'
}
