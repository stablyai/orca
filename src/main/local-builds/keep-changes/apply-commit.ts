import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { git, lastLine, lines, pathExists, succeeds } from './git-commands'
import { KeepChangesStop } from './keep-changes-stop'
import type { Job } from './update-state'

type ApplyResult =
  | { kind: 'applied' }
  | { kind: 'already-official' }
  | { kind: 'conflict'; files: string[] }

export async function isApplying(folder: string): Promise<boolean> {
  const path = await git(folder, ['rev-parse', '--git-path', 'CHERRY_PICK_HEAD'])
  return pathExists(resolve(folder, path))
}

async function unmergedFiles(folder: string): Promise<string[]> {
  return lines(await git(folder, ['diff', '--name-only', '--diff-filter=U']))
}

/** A copy that was cut off leaves edits without a cherry-pick in progress. */
async function clearCutOffCopy(folder: string, head: string): Promise<void> {
  await rm(await git(folder, ['rev-parse', '--path-format=absolute', '--git-path', 'index.lock']), {
    force: true
  })
  // They could also be someone's half-finished resolution, so keep them reachable.
  const edits = await git(folder, ['stash', 'create'])
  if (edits) {
    await git(folder, ['update-ref', `refs/orca-update/saved-${edits.slice(0, 12)}`, edits])
    await git(folder, ['reset', '--hard', head])
  }
}

/** Copies one commit. A conflict is left in the folder for someone to resolve. */
async function applyCommit(folder: string, id: string): Promise<ApplyResult> {
  try {
    await git(folder, ['cherry-pick', id])
    return { kind: 'applied' }
  } catch (error) {
    const files = await unmergedFiles(folder)
    if (files.length > 0) {
      return { kind: 'conflict', files }
    }
    if ((await isApplying(folder)) && (await succeeds(folder, ['diff', '--cached', '--quiet']))) {
      await git(folder, ['cherry-pick', '--skip'])
      return { kind: 'already-official' }
    }
    throw new KeepChangesStop('apply-failed', [lastLine(error)])
  }
}

/** Finishes the stopped commit after its conflicts were resolved. */
async function finishConflict(folder: string): Promise<ApplyResult> {
  const files = await unmergedFiles(folder)
  if (files.length > 0) {
    return { kind: 'conflict', files }
  }
  const marked = await git(folder, ['diff', '--cached', '--check']).then(
    () => [],
    // Whitespace complaints also fail the check; only leftover markers matter here.
    (error: unknown) =>
      lines(outputOf(error))
        .filter((line) => line.endsWith('leftover conflict marker'))
        .map((line) => line.slice(0, line.indexOf(':')))
  )
  if (marked.length > 0) {
    return { kind: 'conflict', files: [...new Set(marked)] }
  }
  if (await succeeds(folder, ['diff', '--cached', '--quiet'])) {
    await git(folder, ['cherry-pick', '--skip'])
    return { kind: 'already-official' }
  }
  await git(folder, ['-c', 'core.editor=true', 'cherry-pick', '--continue'])
  return { kind: 'applied' }
}

function outputOf(error: unknown): string {
  return error && typeof error === 'object' && 'stdout' in error ? String(error.stdout) : ''
}

/** Copies the next commit, or finishes the one that stopped. */
export async function applyNext(
  { folder, headBefore }: Pick<Job, 'folder' | 'headBefore'>,
  id: string,
  saveHead: (head: string) => void
): Promise<ApplyResult & { retried?: boolean }> {
  if (await isApplying(folder)) {
    return { ...(await finishConflict(folder)), retried: true }
  }
  const head = await git(folder, ['rev-parse', 'HEAD'])
  if (headBefore && headBefore !== head) {
    // An agent already ran `git cherry-pick --continue`.
    return { kind: 'applied' }
  }
  await clearCutOffCopy(folder, head)
  saveHead(head)
  return applyCommit(folder, id)
}
