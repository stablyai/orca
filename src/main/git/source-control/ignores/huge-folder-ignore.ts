import { appendFile, lstat, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { resolveContainedGitignoreWritePath } from '../../../workspace-hooks/issue-command-containment'
import { checkIgnoredPaths } from './check-ignored-paths'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'

// Offer common dependency/build folders when unignored content saturates status.
const KNOWN_HUGE_FOLDER_NAMES = [
  'node_modules',
  '.next',
  'dist',
  'build',
  'target',
  'vendor',
  '.dart_tool',
  '.gradle',
  '.turbo',
  'Pods'
]

// Query `name/` against the rules, not the index, so the offer and the append agree on every folder.
async function checkIgnoredByRules(
  worktreePath: string,
  names: string[],
  options: GitRuntimeOptions
): Promise<Set<string>> {
  const ignored = new Set(
    await checkIgnoredPaths(
      worktreePath,
      names.map((name) => `${name}/`),
      { ...options, noIndex: true }
    )
  )
  return new Set(names.filter((name) => ignored.has(`${name}/`)))
}

export async function findKnownHugeFolderPathsToIgnore(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  // lstat skips symlinked folders: Git never matches a `name/` rule against a symlink.
  const isDirectory = await Promise.all(
    KNOWN_HUGE_FOLDER_NAMES.map((name) =>
      lstat(path.join(worktreePath, name)).then(
        (stats) => stats.isDirectory(),
        () => false
      )
    )
  )
  const existing = KNOWN_HUGE_FOLDER_NAMES.filter((_, index) => isDirectory[index])
  if (existing.length === 0) {
    return []
  }
  const ignored = await checkIgnoredByRules(worktreePath, existing, options).catch(
    () => new Set<string>()
  )
  return existing.filter((name) => !ignored.has(name))
}

/** Append an allowlisted folder pattern once; reject renderer input that could inject arbitrary ignore lines. */
export async function appendFolderToGitignore(
  worktreePath: string,
  folderName: string,
  options: GitRuntimeOptions = {}
): Promise<boolean> {
  const safeFolderName = folderName.trim()
  if (!KNOWN_HUGE_FOLDER_NAMES.includes(safeFolderName) || /[\\/\r\n]/.test(safeFolderName)) {
    throw new Error(`Refusing to add unrecognized folder to .gitignore: ${folderName}`)
  }
  const gitignorePath = await resolveContainedGitignoreWritePath(worktreePath)
  if (!gitignorePath) {
    throw new Error('Refusing to update .gitignore outside the repository.')
  }
  const line = `${safeFolderName}/`
  let existingContent = ''
  try {
    existingContent = await readFile(gitignorePath, 'utf-8')
  } catch {}
  const alreadyIgnored = await checkIgnoredByRules(worktreePath, [safeFolderName], options)
    .then((ignored) => ignored.has(safeFolderName))
    .catch(() =>
      existingContent
        .split(/\r?\n/)
        .map((l) => l.trim())
        .some((l) => l === safeFolderName || l === line)
    )
  if (alreadyIgnored) {
    return false
  }
  const needsLeadingNewline = existingContent.length > 0 && !existingContent.endsWith('\n')
  await appendFile(gitignorePath, `${needsLeadingNewline ? '\n' : ''}${line}\n`, 'utf-8')
  return true
}
