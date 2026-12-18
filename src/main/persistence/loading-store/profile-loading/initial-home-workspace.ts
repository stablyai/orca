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

async function createHomeFolder(): Promise<string> {
  const home = getAppEnvironment().getPath('home')
  if (!isAbsolute(home)) {
    throw new Error('Expected an absolute home directory')
  }
  try {
    const projects = defaultProjectsDirectory(home)
    // An automatic first launch must not follow a redirected project tree.
    for (const parent of [dirname(projects), projects]) {
      if (await createDirectory(parent)) {
        continue
      }
      if (!(await lstat(parent)).isDirectory()) {
        throw new Error(`Expected a directory at ${parent}`)
      }
      // A checkout or linked worktree would capture files created in the new workspace.
      const marker = await lstat(join(parent, '.git')).catch((error: unknown) => {
        if (isErrnoCode(error, 'ENOENT')) {
          return undefined
        }
        throw error
      })
      if (marker) {
        throw new Error(`Existing Git checkout at ${parent}`)
      }
    }
    return await reserveWorkspaceFolder(projects, 'Home')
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
      return path
    }
  }
  return mkdtemp(join(parent, `${name}-`))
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
