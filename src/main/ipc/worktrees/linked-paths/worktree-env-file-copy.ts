import type { Dirent } from 'node:fs'
import { lstat, mkdir, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { copyPath } from '../../../../shared/copy-path'
import { relativePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import { shouldIncludeQuickOpenPath } from '../../../../shared/quick-open/quick-open-filter'
import type { Project } from '../../../../shared/project/project-types'

export type WorktreeEnvFileProjectsSource = {
  getProjects?: () => readonly Pick<Project, 'sourceRepoIds' | 'config'>[]
}

/** True when the project that owns this repo asks for .env* copies into new worktrees. */
export function projectCopiesEnvFiles(
  store: WorktreeEnvFileProjectsSource | undefined,
  repoId: string
): boolean {
  const projects = store?.getProjects?.()
  if (!projects) {
    return false
  }
  return projects.some(
    (project) => project.sourceRepoIds.includes(repoId) && project.config?.copyEnvFiles === true
  )
}

/** Copy every .env* file under the primary checkout into a new worktree; a failed copy degrades to a warning. */
export async function copyWorktreeEnvFiles(
  primaryPath: string,
  worktreePath: string
): Promise<string | undefined> {
  // A worktree nested inside the primary must not feed its own local files back into itself.
  const nestedWorktreeRelPath = relativePathInsideRoot(primaryPath, worktreePath)
  const relPaths: string[] = []
  const unreadable: string[] = []
  await collectEnvFileRelPaths(primaryPath, '', nestedWorktreeRelPath, relPaths, unreadable)
  const failed: string[] = []
  for (const relPath of relPaths) {
    const destPath = join(worktreePath, relPath)
    try {
      await assertNoSymlinkAncestors(worktreePath, relPath)
      await mkdir(dirname(destPath), { recursive: true })
      // A file the branch already carries wins; never overwrite checkout content.
      await copyPath(join(primaryPath, relPath), destPath, {
        recursive: true,
        force: false,
        errorOnExist: false
      })
    } catch (error) {
      console.warn(`[worktree-env] Failed to copy ${relPath}:`, error)
      failed.push(relPath)
    }
  }
  const warnings: string[] = []
  if (failed.length > 0) {
    const names = formatNames(failed)
    const them = failed.length === 1 ? 'it' : 'them'
    warnings.push(
      `Could not copy ${names} into the new workspace. Copy ${them} in manually if this workspace needs ${them}.`
    )
  }
  if (unreadable.length > 0) {
    warnings.push(
      `Could not search ${formatNames(unreadable)} for .env files, so some may be missing from the new workspace.`
    )
  }
  return warnings.length > 0 ? warnings.join(' ') : undefined
}

function formatNames(relPaths: readonly string[]): string {
  const listed = relPaths
    .slice(0, 3)
    .map((relPath) => `"${relPath}"`)
    .join(', ')
  const extra = relPaths.length - 3
  return extra > 0 ? `${listed} and ${extra} more` : listed
}

/** A branch can carry a symlinked folder; mkdir and copy would follow it out of the worktree. */
async function assertNoSymlinkAncestors(worktreePath: string, relPath: string): Promise<void> {
  const segments = relPath.split('/').slice(0, -1)
  let current = worktreePath
  for (const segment of segments) {
    current = join(current, segment)
    let stats
    try {
      stats = await lstat(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return
      }
      throw error
    }
    if (!stats.isDirectory()) {
      throw new Error(`Refusing to copy through non-directory ${current}`)
    }
  }
}

/** Collect root-relative `/`-separated .env* paths, pruning the same generated trees quick-open hides. */
async function collectEnvFileRelPaths(
  dirPath: string,
  relDirPath: string,
  nestedWorktreeRelPath: string | null,
  out: string[],
  unreadable: string[]
): Promise<void> {
  let entries: Dirent[]
  try {
    entries = await readdir(dirPath, { withFileTypes: true })
  } catch (error) {
    console.warn(`[worktree-env] Could not list ${dirPath}:`, error)
    unreadable.push(relDirPath === '' ? '.' : relDirPath)
    return
  }
  for (const entry of entries) {
    const relPath = relDirPath === '' ? entry.name : `${relDirPath}/${entry.name}`
    if (nestedWorktreeRelPath !== null && relPath === nestedWorktreeRelPath) {
      continue
    }
    if (entry.isDirectory()) {
      // Dirent types come from lstat, so symlinked folders never match and are not followed.
      if (shouldIncludeQuickOpenPath(relPath)) {
        const childPath = join(dirPath, entry.name)
        // The listing can be stale; a swapped-in symlink must not be followed.
        const stats = await lstat(childPath).catch(() => null)
        if (stats?.isDirectory()) {
          await collectEnvFileRelPaths(childPath, relPath, nestedWorktreeRelPath, out, unreadable)
        }
      }
    } else if (entry.isFile() && entry.name.startsWith('.env')) {
      // Dotenv convention: .env, .env.local, .env.development, and every other .env* file, at any depth.
      if (shouldIncludeQuickOpenPath(relPath)) {
        out.push(relPath)
      }
    }
  }
}
