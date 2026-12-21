import { relativePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import { normalizeWorktreeIncludeRelativePath } from '../../../../shared/file-access/worktree-include-relative-path'
import type { ProjectMultiMemberWorktreePlan } from './project-worktree-companion-members'
import { runTaskFolderGit } from './task-folder-git'
import {
  copyWorktreeIncludedFiles,
  readWorktreeIncludeFromOrcaYaml
} from './task-folder-include-copy'

async function isIgnoredByAnchor(
  anchorCheckoutPath: string,
  relativePath: string
): Promise<boolean> {
  try {
    // Why: the member dir doesn't exist in the new checkout yet, so directory-only rules need the trailing slash.
    await runTaskFolderGit(anchorCheckoutPath, ['check-ignore', '-q', '--', `${relativePath}/`])
    return true
  } catch {
    return false
  }
}

function resolveNestedCandidatePaths(plan: ProjectMultiMemberWorktreePlan): string[] {
  if (plan.anchor.kind !== 'git') {
    return []
  }
  const candidates = plan.companions.flatMap((companion) => {
    const relativePath =
      companion.kind === 'git'
        ? relativePathInsideRoot(plan.anchor.sourcePath, companion.sourcePath)
        : null
    const unsafe = relativePath
      ?.split('/')
      .some((segment) => segment === '.' || segment === '..' || segment.toLowerCase() === '.git')
    return relativePath && !unsafe ? [{ companion, relativePath }] : []
  })
  return candidates
    .filter(
      ({ companion }) =>
        !candidates.some(
          (other) =>
            other.companion !== companion &&
            (relativePathInsideRoot(other.companion.sourcePath, companion.sourcePath) !== null ||
              relativePathInsideRoot(companion.sourcePath, other.companion.sourcePath) !== null)
        )
    )
    .map(({ relativePath }) => relativePath)
}

function isPathInsideRelativePath(candidate: string | null, root: string): boolean {
  if (!candidate) {
    return false
  }
  const foldedCandidate = candidate.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  const foldedRoot = root.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  return foldedCandidate === foldedRoot || foldedCandidate.startsWith(`${foldedRoot}/`)
}

/** Meta-repo layout: git companions whose source sits inside the anchor source at a path the anchor checkout ignores keep that relative path (memberId -> relative path). */
export async function resolveNestedCompanionPaths(
  plan: ProjectMultiMemberWorktreePlan,
  anchorCheckoutPath: string
): Promise<Map<string, string>> {
  const nested = new Map<string, string>()
  if (plan.anchor.kind !== 'git') {
    return nested
  }
  const candidates = plan.companions.flatMap((companion) => {
    const relativePath =
      companion.kind === 'git'
        ? relativePathInsideRoot(plan.anchor.sourcePath, companion.sourcePath)
        : null
    const unsafe = relativePath
      ?.split('/')
      .some((segment) => segment === '.' || segment === '..' || segment.toLowerCase() === '.git')
    return relativePath && !unsafe ? [{ companion, relativePath }] : []
  })
  for (const { companion, relativePath } of candidates) {
    // Why: a member inside another nested member cannot live in two worktrees at once, so both stay flat.
    const overlaps = candidates.some(
      (other) =>
        other.companion !== companion &&
        (relativePathInsideRoot(other.companion.sourcePath, companion.sourcePath) !== null ||
          relativePathInsideRoot(companion.sourcePath, other.companion.sourcePath) !== null)
    )
    if (!overlaps && (await isIgnoredByAnchor(anchorCheckoutPath, relativePath))) {
      nested.set(companion.memberId, relativePath)
    }
  }
  return nested
}

/** Copies the anchor's orca.yaml worktree.include files, skipping nested member paths so their `git worktree add` targets stay free. */
export async function copyAnchorIncludedFiles(
  plan: ProjectMultiMemberWorktreePlan,
  anchorCheckoutPath: string
): Promise<Map<string, string>> {
  const include = (await readWorktreeIncludeFromOrcaYaml(plan.anchor.sourcePath)) ?? []
  const ignoreFiles = include.filter(
    (entry) => normalizeWorktreeIncludeRelativePath(entry)?.endsWith('.gitignore') === true
  )
  const candidateNestedPaths = resolveNestedCandidatePaths(plan)
  const stagedIgnoreFiles = ignoreFiles.filter(
    (entry) =>
      !candidateNestedPaths.some((candidate) =>
        isPathInsideRelativePath(normalizeWorktreeIncludeRelativePath(entry), candidate)
      )
  )
  if (stagedIgnoreFiles.length > 0) {
    await copyWorktreeIncludedFiles(plan.anchor.sourcePath, anchorCheckoutPath, stagedIgnoreFiles)
  }
  const nestedPaths = await resolveNestedCompanionPaths(plan, anchorCheckoutPath)
  const remaining = include.filter((entry) => !stagedIgnoreFiles.includes(entry))
  await copyWorktreeIncludedFiles(plan.anchor.sourcePath, anchorCheckoutPath, remaining, [
    ...nestedPaths.values()
  ])
  return nestedPaths
}
