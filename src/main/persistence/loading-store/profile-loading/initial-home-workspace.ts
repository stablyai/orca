import { lstat, mkdir, mkdtemp, readdir, readFile, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { Repo } from '../../../../shared/repository/repo-types'
import { defaultProjectsDirectory } from '../../../runtime/repositories/default-create-project-parent'
import { createLocalProjectRecord } from '../../../workspaces/catalog/local-project-record'

function isErrnoCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

async function createDirectory(path: string): Promise<boolean> {
  try {
    await mkdir(path)
    return true
  } catch (error) {
    if (isErrnoCode(error, 'EEXIST')) {
      return false
    }
    throw error
  }
}

async function inspectDirectory(path: string) {
  const stat = await lstat(path, { bigint: true })
  if (!stat.isDirectory()) {
    throw new Error(`Expected a directory at ${path}`)
  }
  return stat
}

async function hasGitMarker(parent: string): Promise<boolean> {
  try {
    await lstat(join(parent, '.git'))
    return true
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      return false
    }
    throw error
  }
}

type DirectoryIdentity = { path: string; dev: bigint; ino: bigint }

async function identify(path: string): Promise<DirectoryIdentity> {
  const { dev, ino } = await inspectDirectory(path)
  return { path, dev, ino }
}

async function createHomeFolder(): Promise<string> {
  const home = getAppEnvironment().getPath('home')
  if (!isAbsolute(home)) {
    throw new Error('Expected an absolute home directory')
  }
  try {
    const projects = defaultProjectsDirectory(home)
    const anchored: DirectoryIdentity[] = []
    for (const parent of [dirname(projects), projects]) {
      const created = await createDirectory(parent)
      anchored.push(await identify(parent))
      if (!created && (await hasGitMarker(parent))) {
        throw new Error(`Existing Git checkout at ${parent}`)
      }
    }
    const reserved = await reserveWorkspaceFolder(projects, 'Home')
    // No descriptor-relative mkdir exists here, so prove afterwards that neither parent was
    // swapped during the reservation and that the folder made is the one at this path.
    for (const before of [...anchored, reserved]) {
      const after = await identify(before.path)
      if (after.dev !== before.dev || after.ino !== before.ino) {
        throw new Error(`Workspace folder changed at ${before.path}`)
      }
    }
    return reserved.path
  } catch (error) {
    console.warn('[startup] Default projects directory unavailable, trying ~/Orca Home:', error)
    return (await reserveWorkspaceFolder(home, 'Orca Home')).path
  }
}

async function reserveWorkspaceFolder(parent: string, name: string): Promise<DirectoryIdentity> {
  // Claim a fresh directory atomically, even when two profiles start together.
  for (let index = 1; index <= 20; index++) {
    const path = join(parent, index === 1 ? name : `${name} ${index}`)
    if (await createDirectory(path)) {
      return identify(path)
    }
  }
  return identify(await mkdtemp(join(parent, `${name}-`)))
}

async function readReservedHomeFolder(reservationFile: string): Promise<string | undefined> {
  try {
    const { path }: { path?: unknown } = JSON.parse(await readFile(reservationFile, 'utf-8'))
    if (typeof path === 'string' && isAbsolute(path)) {
      await inspectDirectory(path)
      // Never adopt files: only the untouched folder of a launch that died before saving.
      if ((await readdir(path)).length === 0) {
        return path
      }
    }
  } catch {
    // No usable reservation; a new folder is reserved.
  }
  return undefined
}

// Folders this process created, so a failed profile creation removes only its own.
const createdHomeFolders = new Set<string>()

/** Remove the folder of a Home project that was never saved; one with content is kept. */
export async function discardInitialHomeProject(home: Repo): Promise<void> {
  if (createdHomeFolders.delete(home.path)) {
    await rmdir(home.path).catch(() => {})
  }
}

/** `reservationFile` lets a launch that died before its first save reuse the folder it created. */
export async function createInitialHomeProject(
  reservationFile?: string
): Promise<Repo | undefined> {
  let path = reservationFile && (await readReservedHomeFolder(reservationFile))
  if (!path) {
    try {
      path = await createHomeFolder()
    } catch (error) {
      console.warn(
        '[startup] Could not create the Home workspace, using the home directory:',
        error
      )
      return homeDirectoryProject()
    }
    createdHomeFolders.add(path)
    if (reservationFile) {
      await writeFile(reservationFile, JSON.stringify({ path }), 'utf-8').catch((error: unknown) =>
        console.warn('[startup] Could not record the Home workspace reservation:', error)
      )
    }
  }
  return createLocalProjectRecord({
    path,
    kind: 'folder',
    displayName: basename(path),
    detected: { repoIcon: { type: 'lucide', name: 'House' } }
  })
}

/** Last resort: a fresh profile still opens in a workspace, the home directory itself. */
function homeDirectoryProject(): Repo | undefined {
  try {
    const home = getAppEnvironment().getPath('home')
    return isAbsolute(home)
      ? createLocalProjectRecord({ path: home, kind: 'folder', displayName: '~' })
      : undefined
  } catch {
    return undefined
  }
}
