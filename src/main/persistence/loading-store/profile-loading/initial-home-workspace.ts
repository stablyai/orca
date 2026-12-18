import { lstat, mkdir, mkdtemp } from 'node:fs/promises'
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
    await mkdir(path, { mode: 0o700 })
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
  if (
    process.platform !== 'win32' &&
    process.getuid &&
    (stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o022n) !== 0n)
  ) {
    throw new Error(`Expected a private workspace parent at ${path}`)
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

async function createHomeFolder(): Promise<string> {
  const home = getAppEnvironment().getPath('home')
  if (!isAbsolute(home)) {
    throw new Error('Expected an absolute home directory')
  }
  try {
    const projects = defaultProjectsDirectory(home)
    const parents: { parent: string; before: { dev: bigint; ino: bigint } }[] = []
    for (const parent of [dirname(projects), projects]) {
      const created = await createDirectory(parent)
      const before = await inspectDirectory(parent)
      parents.push({ parent, before })
      if (!created && (await hasGitMarker(parent))) {
        throw new Error(`Existing Git checkout at ${parent}`)
      }
    }
    const path = await reserveWorkspaceFolder(projects, 'Home')
    // Check for parent replacement across the asynchronous reservation.
    for (const { parent, before } of parents) {
      const after = await inspectDirectory(parent)
      if (after.dev !== before.dev || after.ino !== before.ino) {
        throw new Error(`Workspace parent changed at ${parent}`)
      }
    }
    return path
  } catch (error) {
    console.warn('[startup] Default projects directory unavailable, trying ~/Orca Home:', error)
    return reserveWorkspaceFolder(home, 'Orca Home')
  }
}

async function reserveWorkspaceFolder(parent: string, name: string): Promise<string> {
  // Claim a fresh directory atomically, even when two profiles start together.
  for (let index = 1; index <= 20; index++) {
    const path = join(parent, index === 1 ? name : `${name} ${index}`)
    if (await createDirectory(path)) {
      await inspectDirectory(path)
      return path
    }
  }
  const path = await mkdtemp(join(parent, `${name}-`))
  await inspectDirectory(path)
  return path
}

export async function createInitialHomeProject(): Promise<Repo | undefined> {
  let path: string
  try {
    path = await createHomeFolder()
  } catch (error) {
    console.warn('[startup] Could not create the Home workspace:', error)
    return undefined
  }
  return createLocalProjectRecord({
    path,
    kind: 'folder',
    displayName: basename(path),
    detected: { repoIcon: { type: 'lucide', name: 'House' } }
  })
}
