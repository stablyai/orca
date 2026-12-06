// Direct async `.git` / `HEAD` branch lookup for local Git worktrees without spawning Git.
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

const GIT_SPACE_RE = /^[ \t\r\n]+|[ \t\r\n]+$/g

export type LocalGitBranchResult =
  | { kind: 'branch'; branch: string }
  | { kind: 'detached' }
  | { kind: 'missing' }
  | { kind: 'fallback' }

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}

function parseHeadBranch(headText: string): LocalGitBranchResult {
  const trimmed = headText.replace(GIT_SPACE_RE, '')
  if (!trimmed.startsWith('ref:')) {
    return { kind: 'detached' }
  }
  const target = trimmed.slice('ref:'.length).replace(GIT_SPACE_RE, '')
  if (!target.startsWith('refs/heads/') || /[ \t\r\n]/.test(target)) {
    return { kind: 'detached' }
  }
  const branch = target.slice('refs/heads/'.length)
  if (!branch) {
    return { kind: 'detached' }
  }
  // Git's reftable backend leaves `ref: refs/heads/.invalid` as a placeholder in HEAD.
  if (branch === '.invalid') {
    return { kind: 'fallback' }
  }
  return { kind: 'branch', branch }
}

export async function readLocalGitBranch(worktreePath: string): Promise<LocalGitBranchResult> {
  const dotGitPath = path.join(worktreePath, '.git')
  let gitDir: string
  let rawGitDir: string | null = null
  try {
    const raw = await readFile(dotGitPath, 'utf8')
    const lineEnd = raw.indexOf('\n')
    const firstLine = (lineEnd === -1 ? raw : raw.slice(0, lineEnd)).replace(/\r$/, '')
    if (!firstLine.startsWith('gitdir:')) {
      return { kind: 'missing' }
    }
    rawGitDir = firstLine.slice('gitdir:'.length).replace(/^[ \t]+/, '')
    if (!rawGitDir) {
      return { kind: 'missing' }
    }
    gitDir = path.resolve(worktreePath, rawGitDir)
  } catch (error) {
    const code = errorCode(error)
    // Main worktrees have a `.git` directory (`EISDIR` on POSIX; Windows may report `EISDIR`, `EPERM`, or `EACCES`).
    if (code === 'EISDIR' || code === 'EPERM' || code === 'EACCES') {
      gitDir = dotGitPath
    } else {
      return { kind: 'missing' }
    }
  }
  try {
    return parseHeadBranch(await readFile(path.join(gitDir, 'HEAD'), 'utf8'))
  } catch (error) {
    if (rawGitDir && !path.isAbsolute(rawGitDir) && errorCode(error) === 'ENOENT') {
      try {
        const realWorktreePath = await realpath(worktreePath)
        const resolvedGitDir = path.resolve(realWorktreePath, rawGitDir)
        if (resolvedGitDir !== gitDir) {
          return parseHeadBranch(await readFile(path.join(resolvedGitDir, 'HEAD'), 'utf8'))
        }
      } catch {
        return { kind: 'missing' }
      }
    }
    return { kind: 'missing' }
  }
}
