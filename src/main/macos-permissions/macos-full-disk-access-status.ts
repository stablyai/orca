import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { DeveloperPermissionStatus } from '../../shared/app-lifecycle/permissions/developer-permissions-types'

type ReadProbe = (filePath: string) => Promise<void>

async function readProbeByte(filePath: string): Promise<void> {
  const handle = await open(filePath, 'r')
  try {
    await handle.read(Buffer.alloc(1), 0, 1, 0)
  } finally {
    await handle.close()
  }
}

function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

export const MACOS_SYSTEM_TCC_DB_PATH = '/Library/Application Support/com.apple.TCC/TCC.db'

async function probeDatabasePath(
  databasePath: string,
  readProbe: ReadProbe
): Promise<{ status: DeveloperPermissionStatus; missing: boolean }> {
  try {
    await readProbe(databasePath)
    return { status: 'granted', missing: false }
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EACCES' || code === 'EPERM') {
      return { status: 'denied', missing: false }
    }
    return { status: 'unknown', missing: code === 'ENOENT' || code === 'ENOTDIR' }
  }
}

export async function probeMacosFullDiskAccess({
  homeDirectory = homedir(),
  systemDatabasePath = MACOS_SYSTEM_TCC_DB_PATH,
  readProbe = readProbeByte
}: {
  homeDirectory?: string
  systemDatabasePath?: string | null
  readProbe?: ReadProbe
} = {}): Promise<DeveloperPermissionStatus> {
  const userDatabasePath = join(
    homeDirectory,
    'Library',
    'Application Support',
    'com.apple.TCC',
    'TCC.db'
  )
  const userResult = await probeDatabasePath(userDatabasePath, readProbe)
  if (!userResult.missing || !systemDatabasePath || systemDatabasePath === userDatabasePath) {
    return userResult.status
  }
  // Fresh or per-user-empty macOS accounts lack ~/Library/.../TCC.db; fall back to the system TCC database.
  return (await probeDatabasePath(systemDatabasePath, readProbe)).status
}

export async function getMacosFullDiskAccessStatus(): Promise<DeveloperPermissionStatus> {
  return process.platform === 'darwin' ? probeMacosFullDiskAccess() : 'unsupported'
}
