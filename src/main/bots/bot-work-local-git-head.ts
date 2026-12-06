// Direct async `.git` / `HEAD` branch lookup for local Git worktrees without spawning Git.
import { constants as fsConstants } from 'node:fs'
import { lstat, open, readFile, readlink, realpath, type FileHandle } from 'node:fs/promises'
import path from 'node:path'

const GIT_SPACE_RE = /^[ \t\r\n]+|[ \t\r\n]+$/g
const MAX_SYMREF_DEPTH = 10
const NO_FOLLOW = fsConstants.O_NOFOLLOW

export type RepoCommonDirCache = Map<string, Promise<string | null>>

export type LocalGitBranchResult =
  | { kind: 'branch'; branch: string }
  | { kind: 'detached' }
  | { kind: 'missing' }
  | { kind: 'fallback' }

type RefFileRead = { kind: 'text'; text: string } | { kind: 'missing' } | { kind: 'fallback' }

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}

function firstLineTrimCr(text: string): string {
  const lineEnd = text.indexOf('\n')
  return (lineEnd === -1 ? text : text.slice(0, lineEnd)).replace(/\r$/, '')
}

async function readSymlinkRef(refPath: string): Promise<RefFileRead> {
  try {
    const rawTarget = await readlink(refPath)
    const target = process.platform === 'win32' ? rawTarget.replaceAll('\\', '/') : rawTarget
    return target.startsWith('refs/')
      ? { kind: 'text', text: `ref: ${target}` }
      : { kind: 'fallback' }
  } catch (error) {
    const code = errorCode(error)
    return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'missing' } : { kind: 'fallback' }
  }
}

async function readRefFile(refPath: string): Promise<RefFileRead> {
  if (NO_FOLLOW === undefined) {
    try {
      const info = await lstat(refPath)
      if (info.isSymbolicLink()) {
        return await readSymlinkRef(refPath)
      }
      if (info.isDirectory()) {
        return { kind: 'missing' }
      }
      return { kind: 'text', text: await readFile(refPath, 'utf8') }
    } catch (error) {
      const code = errorCode(error)
      return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'missing' } : { kind: 'fallback' }
    }
  }
  let handle: FileHandle | undefined
  try {
    handle = await open(refPath, fsConstants.O_RDONLY | NO_FOLLOW)
    return { kind: 'text', text: await handle.readFile({ encoding: 'utf8' }) }
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ELOOP' || code === 'EMLINK') {
      return await readSymlinkRef(refPath)
    }
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') {
      return { kind: 'missing' }
    }
    return { kind: 'fallback' }
  } finally {
    await handle?.close().catch(() => {})
  }
}

function parseSymrefTarget(refText: string): string | null {
  const trimmed = refText.replace(GIT_SPACE_RE, '')
  if (!trimmed.startsWith('ref:')) {
    return null
  }
  const target = trimmed.slice('ref:'.length).replace(GIT_SPACE_RE, '')
  return target && !/[ \t\r\n]/.test(target) ? target : null
}

function isSafeRefPath(refName: string): boolean {
  return (
    !refName.includes('\\') &&
    !refName.includes('\0') &&
    !refName.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
  )
}

async function resolveBranchSymrefChain(
  commonDir: string,
  initialRef: string
): Promise<LocalGitBranchResult> {
  let current = initialRef
  const seen = new Set<string>([current])
  for (let depth = 0; depth < MAX_SYMREF_DEPTH; depth += 1) {
    if (!current.startsWith('refs/heads/')) {
      return { kind: 'fallback' }
    }
    const branch = current.slice('refs/heads/'.length)
    if (!branch) {
      return { kind: 'detached' }
    }
    if (branch === '.invalid' || !isSafeRefPath(current)) {
      return { kind: 'fallback' }
    }
    const refRead = await readRefFile(path.join(commonDir, ...current.split('/')))
    if (refRead.kind === 'fallback') {
      return { kind: 'fallback' }
    }
    if (refRead.kind === 'missing') {
      return { kind: 'branch', branch }
    }
    const next = parseSymrefTarget(refRead.text)
    if (!next) {
      return { kind: 'branch', branch }
    }
    if (seen.has(next)) {
      return { kind: 'fallback' }
    }
    seen.add(next)
    current = next
  }
  return { kind: 'fallback' }
}

async function resolveCommonDirFromGitDir(gitDir: string): Promise<string | null> {
  try {
    const raw = await readFile(path.join(gitDir, 'commondir'), 'utf8')
    const rel = firstLineTrimCr(raw)
    return rel ? path.resolve(gitDir, rel) : null
  } catch (error) {
    const code = errorCode(error)
    return code === 'ENOENT' || code === 'ENOTDIR' ? gitDir : null
  }
}

async function resolveCheckoutGitDir(
  checkoutPath: string,
  allowBareRepo: boolean
): Promise<{ gitDir: string; rawGitDir: string | null } | null> {
  const dotGitPath = path.join(checkoutPath, '.git')
  try {
    const raw = await readFile(dotGitPath, 'utf8')
    const firstLine = firstLineTrimCr(raw)
    if (!firstLine.startsWith('gitdir:')) {
      return null
    }
    const rawGitDir = firstLine.slice('gitdir:'.length).replace(/^[ \t]+/, '')
    if (!rawGitDir) {
      return null
    }
    return { gitDir: path.resolve(checkoutPath, rawGitDir), rawGitDir }
  } catch (error) {
    const code = errorCode(error)
    // Main worktrees have a `.git` directory (`EISDIR` on POSIX; Windows may report `EISDIR`, `EPERM`, or `EACCES`).
    if (code === 'EISDIR' || code === 'EPERM' || code === 'EACCES') {
      return { gitDir: dotGitPath, rawGitDir: null }
    }
    if (allowBareRepo && (code === 'ENOENT' || code === 'ENOTDIR')) {
      const bareHead = await readRefFile(path.join(checkoutPath, 'HEAD'))
      if (bareHead.kind !== 'missing') {
        return { gitDir: checkoutPath, rawGitDir: null }
      }
    }
    return null
  }
}

export function resolveLocalRepoCommonDir(
  repoId: string,
  repoPath: string,
  cache: RepoCommonDirCache
): Promise<string | null> {
  let pending = cache.get(repoId)
  if (!pending) {
    pending = (async () => {
      const resolved = await resolveCheckoutGitDir(repoPath, true)
      if (!resolved) {
        return null
      }
      let { gitDir } = resolved
      if (resolved.rawGitDir && !path.isAbsolute(resolved.rawGitDir)) {
        const probe = await readRefFile(path.join(gitDir, 'HEAD'))
        if (probe.kind === 'missing') {
          const realRepoPath = await realpath(repoPath).catch(() => null)
          if (realRepoPath) {
            gitDir = path.resolve(realRepoPath, resolved.rawGitDir)
          }
        }
      }
      return resolveCommonDirFromGitDir(gitDir)
    })()
    cache.set(repoId, pending)
  }
  return pending
}

async function sameGitCommonDir(
  left: string,
  right: string,
  canonicalKey: (targetPath: string) => string
): Promise<boolean> {
  if (canonicalKey(left) === canonicalKey(right)) {
    return true
  }
  const [realLeft, realRight] = await Promise.all([
    realpath(left).catch(() => null),
    realpath(right).catch(() => null)
  ])
  return (
    realLeft !== null && realRight !== null && canonicalKey(realLeft) === canonicalKey(realRight)
  )
}

export async function readLocalGitBranchForRepo(
  worktreePath: string,
  repo: { id: string; path: string },
  repoCommonDirCache: RepoCommonDirCache,
  canonicalKey: (targetPath: string) => string
): Promise<LocalGitBranchResult> {
  const [resolved, repoCommonDir] = await Promise.all([
    resolveCheckoutGitDir(worktreePath, false),
    resolveLocalRepoCommonDir(repo.id, repo.path, repoCommonDirCache)
  ])
  if (!resolved || !repoCommonDir) {
    return { kind: 'missing' }
  }
  let { gitDir } = resolved
  let headRead = await readRefFile(path.join(gitDir, 'HEAD'))
  if (headRead.kind === 'missing' && resolved.rawGitDir && !path.isAbsolute(resolved.rawGitDir)) {
    const realWorktreePath = await realpath(worktreePath).catch(() => null)
    const resolvedGitDir = realWorktreePath
      ? path.resolve(realWorktreePath, resolved.rawGitDir)
      : null
    if (resolvedGitDir && resolvedGitDir !== gitDir) {
      gitDir = resolvedGitDir
      headRead = await readRefFile(path.join(gitDir, 'HEAD'))
    }
  }
  if (headRead.kind === 'fallback') {
    return { kind: 'fallback' }
  }
  if (headRead.kind === 'missing') {
    return { kind: 'missing' }
  }
  const worktreeCommonDir = await resolveCommonDirFromGitDir(gitDir)
  if (
    !worktreeCommonDir ||
    !(await sameGitCommonDir(worktreeCommonDir, repoCommonDir, canonicalKey))
  ) {
    return { kind: 'missing' }
  }
  const target = parseSymrefTarget(headRead.text)
  if (!target || !target.startsWith('refs/heads/')) {
    return { kind: 'detached' }
  }
  return resolveBranchSymrefChain(worktreeCommonDir, target)
}
