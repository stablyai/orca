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

type DirectoryIdentity = { path: string; id: string }
/** The Home folder, then the parents it was created through. */
type HomeReservation = [folder: DirectoryIdentity, ...parents: DirectoryIdentity[]]

async function identify(path: string): Promise<DirectoryIdentity> {
  const { dev, ino } = await inspectDirectory(path)
  return { path, id: `${dev}:${ino}` }
}

async function assertUntouched(reservation: HomeReservation): Promise<string> {
  for (const { path, id } of reservation) {
    if ((await identify(path)).id !== id) {
      throw new Error(`Workspace folder changed at ${path}`)
    }
  }
  const [{ path }] = reservation
  if ((await readdir(path)).length > 0) {
    throw new Error(`Expected an empty workspace folder at ${path}`)
  }
  return path
}

async function createHomeFolder(): Promise<HomeReservation> {
  const home = getAppEnvironment().getPath('home')
  if (!isAbsolute(home)) {
    throw new Error('Expected an absolute home directory')
  }
  try {
    const projects = defaultProjectsDirectory(home)
    const parents: DirectoryIdentity[] = []
    for (const parent of [dirname(projects), projects]) {
      const created = await createDirectory(parent)
      parents.push(await identify(parent))
      if (!created && (await hasGitMarker(parent))) {
        throw new Error(`Existing Git checkout at ${parent}`)
      }
    }
    const reservation: HomeReservation = [
      await reserveWorkspaceFolder(projects, 'Home'),
      ...parents
    ]
    // No descriptor-relative mkdir exists here, so prove afterwards that neither parent was
    // swapped during the reservation and that no existing folder with files is adopted.
    await assertUntouched(reservation)
    return reservation
  } catch (error) {
    console.warn('[startup] Default projects directory unavailable, trying ~/Orca Home:', error)
    const reservation: HomeReservation = [await reserveWorkspaceFolder(home, 'Orca Home')]
    await assertUntouched(reservation)
    return reservation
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

function isDirectoryIdentity(value: unknown): value is DirectoryIdentity {
  return (
    typeof value === 'object' &&
    value !== null &&
    'path' in value &&
    typeof value.path === 'string' &&
    isAbsolute(value.path) &&
    'id' in value &&
    typeof value.id === 'string'
  )
}

function isHomeReservation(value: unknown): value is HomeReservation {
  return Array.isArray(value) && value.length > 0 && value.every(isDirectoryIdentity)
}

async function readReservedHomeFolder(reservationFile: string): Promise<string | undefined> {
  try {
    const saved: unknown = JSON.parse(await readFile(reservationFile, 'utf-8'))
    if (isHomeReservation(saved)) {
      const [, ...parents] = saved
      for (const { path } of parents) {
        if (await hasGitMarker(path)) {
          return undefined
        }
      }
      return await assertUntouched(saved)
    }
  } catch {
    // No usable reservation; a new folder is reserved.
  }
  return undefined
}

// Folders this process created, so a failed profile creation removes only its own.
const createdHomeFolders = new Map<string, HomeReservation>()

/** Remove the folder of a Home project that was never saved; one changed since is kept. */
export async function discardInitialHomeProject(home: Repo): Promise<void> {
  const reservation = createdHomeFolders.get(home.path)
  if (reservation) {
    createdHomeFolders.delete(home.path)
    await assertUntouched(reservation)
      .then(rmdir)
      .catch(() => {})
  }
}

/** `reservationFile` lets a launch that died before its first save reuse the folder it created. */
export async function createInitialHomeProject(
  reservationFile?: string
): Promise<Repo | undefined> {
  let path = reservationFile && (await readReservedHomeFolder(reservationFile))
  if (!path) {
    let reservation: HomeReservation
    try {
      reservation = await createHomeFolder()
    } catch (error) {
      console.warn(
        '[startup] Could not create the Home workspace, using the home directory:',
        error
      )
      return homeDirectoryProject()
    }
    path = reservation[0].path
    createdHomeFolders.set(path, reservation)
    if (reservationFile) {
      await writeFile(reservationFile, JSON.stringify(reservation), 'utf-8').catch(
        (error: unknown) =>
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
