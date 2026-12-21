import fs from 'node:fs/promises'
import path from 'node:path'
import { normalizeWorktreeIncludeRelativePath } from '../../../../shared/file-access/worktree-include-relative-path'
import { parseOrcaYaml } from '../../../../shared/workspace-setup/orca-yaml'
import { resolveWorktreeIncludePaths } from '../../../git/worktrees/content-paths/worktree-include-file'
import { formatWorktreeIncludeCopyWarning } from '../../../ipc/worktrees/linked-paths/worktree-include-copy-budget'
import { createWorktreeCopiedPaths } from '../../../ipc/worktrees/linked-paths/worktree-symlinks'

export async function readWorktreeIncludeFromOrcaYaml(
  repoPath: string
): Promise<string[] | undefined> {
  try {
    const raw = await fs.readFile(path.join(repoPath, 'orca.yaml'), 'utf8')
    return parseOrcaYaml(raw)?.worktree?.include
  } catch {
    return undefined
  }
}

function isPathInsideRoot(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** Copy untracked files listed in `worktree.include` into a newly created worktree.
 * Never overwrites existing/tracked files, skips symlinks, and rejects traversal outside the repo root. */
export async function copyWorktreeIncludedFiles(
  sourceRepoPath: string,
  checkoutPath: string,
  includePaths: readonly string[] | undefined,
  skipRelativePaths: readonly string[] = []
): Promise<string[]> {
  if (!includePaths || includePaths.length === 0) {
    return []
  }
  const resolvedSourceRoot = await fs.realpath(sourceRepoPath)
  const resolvedCheckoutRoot = await fs.realpath(checkoutPath)
  const copied: string[] = []

  for (const rawRel of includePaths) {
    const normalized = normalizeWorktreeIncludeRelativePath(rawRel)
    if (
      !normalized ||
      normalized.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalized) ||
      normalized
        .split('/')
        .some((seg) => seg === '' || seg === '.' || seg === '..' || seg === '.git')
    ) {
      continue
    }

    const folded = normalized.toLowerCase()
    if (
      skipRelativePaths.some((skip) => {
        const foldedSkip = skip.toLowerCase()
        return folded === foldedSkip || folded.startsWith(`${foldedSkip}/`)
      })
    ) {
      continue
    }

    const srcCandidate = path.join(resolvedSourceRoot, ...normalized.split('/'))
    const dstCandidate = path.join(resolvedCheckoutRoot, ...normalized.split('/'))
    if (
      !isPathInsideRoot(resolvedSourceRoot, srcCandidate) ||
      !isPathInsideRoot(resolvedCheckoutRoot, dstCandidate)
    ) {
      continue
    }

    let srcStat: Awaited<ReturnType<typeof fs.lstat>>
    try {
      srcStat = await fs.lstat(srcCandidate)
    } catch {
      continue
    }
    // Skip symlinks and verify resolved realpath stays inside source root (blocks intermediate dir symlinks).
    if (srcStat.isSymbolicLink() || !srcStat.isFile()) {
      continue
    }
    let realSrc: string
    try {
      realSrc = await fs.realpath(srcCandidate)
    } catch {
      continue
    }
    if (!isPathInsideRoot(resolvedSourceRoot, realSrc)) {
      continue
    }

    try {
      await fs.lstat(dstCandidate)
      // Never overwrite an already-tracked or existing file in the checkout.
      continue
    } catch {
      // Destination does not exist yet — safe to copy.
    }

    const dstParent = path.dirname(dstCandidate)
    await fs.mkdir(dstParent, { recursive: true })
    const realDstParent = await fs.realpath(dstParent)
    if (
      realDstParent !== resolvedCheckoutRoot &&
      !isPathInsideRoot(resolvedCheckoutRoot, realDstParent)
    ) {
      continue
    }
    await fs.copyFile(realSrc, dstCandidate)
    copied.push(normalized)
  }

  return copied
}

/** Companion checkouts get the same `.worktreeinclude` copy as a regular workspace, plus the `orca.yaml` list. */
export async function copyCompanionIncludedFiles(
  sourceRepoPath: string,
  checkoutPath: string
): Promise<void> {
  const worktreeIncludePaths = await resolveWorktreeIncludePaths(sourceRepoPath)
  if (worktreeIncludePaths.length > 0) {
    const skipped = await createWorktreeCopiedPaths(
      sourceRepoPath,
      checkoutPath,
      worktreeIncludePaths
    )
    const warning = formatWorktreeIncludeCopyWarning(skipped)
    if (warning) {
      console.warn(`[worktree-include] ${warning}`)
    }
  }
  await copyWorktreeIncludedFiles(
    sourceRepoPath,
    checkoutPath,
    await readWorktreeIncludeFromOrcaYaml(sourceRepoPath)
  )
}
