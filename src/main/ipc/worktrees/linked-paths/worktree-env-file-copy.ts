import type { Dirent } from 'node:fs'
import { mkdir, readdir } from 'node:fs/promises'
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
  await collectEnvFileRelPaths(primaryPath, '', nestedWorktreeRelPath, relPaths)
  const failed: string[] = []
  for (const relPath of relPaths) {
    const destPath = join(worktreePath, relPath)
    try {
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
  if (failed.length === 0) {
    return undefined
  }
  const listed = failed
    .slice(0, 3)
    .map((relPath) => `"${relPath}"`)
    .join(', ')
  const extra = failed.length - 3
  const names = extra > 0 ? `${listed} and ${extra} more` : listed
  const them = failed.length === 1 ? 'it' : 'them'
  return `Could not copy ${names} into the new workspace. Copy ${them} in manually if this workspace needs ${them}.`
}

/** Collect root-relative `/`-separated .env* paths, pruning the same generated trees quick-open hides. */
async function collectEnvFileRelPaths(
  dirPath: string,
  relDirPath: string,
  nestedWorktreeRelPath: string | null,
  out: string[]
): Promise<void> {
  let entries: Dirent[]
  try {
    entries = await readdir(dirPath, { withFileTypes: true })
  } catch (error) {
    console.warn(`[worktree-env] Could not list ${dirPath}:`, error)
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
        await collectEnvFileRelPaths(join(dirPath, entry.name), relPath, nestedWorktreeRelPath, out)
      }
    } else if (entry.isFile() && entry.name.startsWith('.env')) {
      // Dotenv convention: .env, .env.local, .env.development, and every other .env* file, at any depth.
      if (shouldIncludeQuickOpenPath(relPath)) {
        out.push(relPath)
      }
    }
  }
}
