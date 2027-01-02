import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveGitMetadataPath } from '#shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import { createWorktreePreparationLockReason } from '#shared/worktree/creation/create-preparation'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  getErrorCode,
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  type AddWorktreeOptions,
  type GitExecOptionsForWorktree,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import { runWorktreeAddWithMissingRegistrationRecovery } from './worktree-add-missing-registration'
import { trySeedWorktreeFromReadyCowTemplate } from './worktree-cow-template'
import { readCowTemplateMachineIdentity } from './worktree-cow-template-registry'
import { refreshPreparationCheckoutIdentity } from './worktree-preparation-lock'

function createPathExistsError(message: string): Error {
  return Object.assign(new Error(message), { code: 'EEXIST' })
}

type CowWorktreeAdd = {
  repoPath: string
  workspaceRoot: string
  worktreePath: string
  branch: string
  base?: { effectiveBase?: string; effectiveBaseOid?: string; startPoint?: string }
  gitAddArgs: readonly string[]
  checkoutWorkersArgs: Promise<readonly string[]> | readonly string[]
  onCheckoutStderr?: (chunk: string) => void
  options: AddWorktreeOptions
}

// The helpers below are not async: each hands back the one promise to wait for, so no check gets older before the step after it.

function isFullOidLength(oid: string): boolean {
  return oid.length === 40 || oid.length === 64
}

function withLockedEmptyCheckout(gitAddArgs: readonly string[], lockReason: string): string[] {
  const addIndex = gitAddArgs.indexOf('add')
  return [
    ...gitAddArgs.slice(0, addIndex + 1),
    '--no-checkout',
    '--lock',
    '--reason',
    lockReason,
    ...gitAddArgs.slice(addIndex + 1)
  ]
}

function checkOutWithGit(
  { worktreePath, onCheckoutStderr, options }: CowWorktreeAdd,
  workers: readonly string[]
): Promise<unknown> {
  // Match `git worktree add`, which always runs `reset --hard --no-recurse-submodules`.
  return gitExecFileAsync([...workers, 'reset', '--hard', '--no-recurse-submodules'], {
    ...gitExecOptions(worktreePath, options),
    admissionClass: 'checkout',
    timeout: resolveWorktreeAddTimeoutMs(),
    ...(onCheckoutStderr ? { onStderr: onCheckoutStderr } : {})
  })
}

function unlockRegisteredCheckout(
  { repoPath, worktreePath, options }: CowWorktreeAdd,
  dstGitDir: string | null
): Promise<unknown> {
  return dstGitDir
    ? unlink(join(dstGitDir, 'locked')).catch((error: unknown) => {
        if (getErrorCode(error) !== 'ENOENT') {
          throw error
        }
      })
    : gitExecFileAsync(['worktree', 'unlock', worktreePath], gitExecOptions(repoPath, options))
}

/** Never rejects. A folder somebody else put at the path stays; then only Git's own entry goes. */
function removeRegisteredCheckout(
  worktreePath: string,
  foreignFolderGitDir: string | null,
  cleanupOpts: GitExecOptionsForWorktree
): Promise<unknown> {
  return foreignFolderGitDir
    ? rm(foreignFolderGitDir, { recursive: true, force: true }).catch(() => {})
    : gitExecFileAsync(
        ['worktree', 'remove', '--force', '--force', worktreePath],
        cleanupOpts
      ).catch(() => {})
}

function runPostCheckoutHook(
  { worktreePath, options }: CowWorktreeAdd,
  targetHead: string
): Promise<unknown> {
  const nullOid = '0'.repeat(targetHead.length)
  return gitExecFileAsync(
    ['hook', 'run', '--ignore-missing', 'post-checkout', '--', nullOid, targetHead, '1'],
    {
      ...gitExecOptions(worktreePath, options),
      timeout: resolveWorktreeAddTimeoutMs()
    }
  )
}

/** Register a worktree via `--no-checkout --lock` and materialize its working tree from a CoW template. */
export async function addWorktreeWithCowTemplate(add: CowWorktreeAdd): Promise<void> {
  const { repoPath, workspaceRoot, worktreePath, branch, base, options } = add
  // Use Orca's PID+machine lock reason so concurrent prune skips it while crash recovery can reclaim it.
  const lockReason = createWorktreePreparationLockReason(
    randomUUID(),
    await readCowTemplateMachineIdentity()
  )
  await runWorktreeAddWithMissingRegistrationRecovery({
    repoPath,
    worktreePath,
    branch,
    base,
    addArgs: withLockedEmptyCheckout(add.gitAddArgs, lockReason),
    checkoutWorkersArgs: [],
    noCheckout: true,
    options
  })

  let targetHead = ''
  let dstGitDir: string | null = null
  let targetExistsRace = false
  try {
    const dotGitPath = join(worktreePath, '.git')
    const [gitFileContent, headResult] = await Promise.all([
      readFile(dotGitPath, 'utf8'),
      gitExecFileAsync(['rev-parse', '--verify', 'HEAD'], gitExecOptions(worktreePath, options))
    ])
    targetHead = headResult.stdout.trim()
    const pointer = parseGitdirMarkerPayload(gitFileContent)
    dstGitDir = pointer ? resolveGitMetadataPath(worktreePath, pointer) : null
    let seeded = false
    if (dstGitDir && isFullOidLength(targetHead)) {
      await unlink(dotGitPath)
      try {
        await rmdir(worktreePath)
      } catch (rmdirError) {
        // Restore `.git` with wx so rollback's `git worktree remove` can still validate and clean up.
        await writeFile(dotGitPath, gitFileContent, { flag: 'wx' }).catch(() => {})
        throw rmdirError
      }
      const seedOutcome = await trySeedWorktreeFromReadyCowTemplate({
        repoPath,
        workspaceRoot,
        dstDir: worktreePath,
        gitFileContent,
        dstGitDir,
        targetHead,
        resetToTargetHead: false,
        options
      })
      if (seedOutcome === 'target-exists') {
        targetExistsRace = true
        throw createPathExistsError(`Worktree path "${worktreePath}" already exists.`)
      }
      seeded = seedOutcome === 'seeded'
      if (!seeded) {
        try {
          await mkdir(worktreePath)
          await writeFile(dotGitPath, gitFileContent, { flag: 'wx' })
        } catch (restoreError) {
          if (getErrorCode(restoreError) === 'EEXIST') {
            targetExistsRace = true
          }
          throw restoreError
        }
      }
    }
    if (!seeded) {
      await checkOutWithGit(add, await add.checkoutWorkersArgs)
    }
    await unlockRegisteredCheckout(add, dstGitDir)
  } catch (materializeError) {
    // Clean up the registered worktree (and brand-new branch) on failure; never delete a foreign target dir.
    const cleanupOpts = gitExecOptions(repoPath, { ...options, signal: undefined })
    await removeRegisteredCheckout(worktreePath, targetExistsRace ? dstGitDir : null, cleanupOpts)
    if (!options.checkoutExistingBranch) {
      await gitExecFileAsync(['branch', '-D', '--', branch], cleanupOpts).catch(() => {})
    }
    throw materializeError
  }

  // Run post-checkout outside rollback: native `git worktree add` keeps the worktree when the hook fails.
  if (isFullOidLength(targetHead)) {
    await runPostCheckoutHook(add, targetHead)
  }
}

/** Seed a freshly locked detached prepared checkout from a ready CoW template; returns true on CoW hit. */
export async function seedPreparedCheckoutFromCowTemplate(args: {
  repoPath: string
  workspaceRoot: string
  worktreePath: string
  dstGitDir: string
  materializationBase: string
  options: GitWorktreeExecOptions
}): Promise<boolean> {
  const { repoPath, workspaceRoot, worktreePath, dstGitDir, materializationBase, options } = args
  const targetHead = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(materializationBase)
    ? materializationBase
    : (
        await gitExecFileAsync(
          ['rev-parse', '--verify', `${materializationBase}^{commit}`],
          gitExecOptions(repoPath, options)
        )
      ).stdout.trim()
  const dotGitPath = join(worktreePath, '.git')
  const gitFileContent = await readFile(dotGitPath, 'utf8')
  await unlink(dotGitPath)
  await rmdir(worktreePath)
  const seedOutcome = await trySeedWorktreeFromReadyCowTemplate({
    repoPath,
    workspaceRoot,
    dstDir: worktreePath,
    gitFileContent,
    dstGitDir,
    targetHead,
    resetToTargetHead: true,
    options
  })
  if (seedOutcome === 'target-exists') {
    throw createPathExistsError(`Prepared worktree path "${worktreePath}" already exists.`)
  }
  const seeded = seedOutcome === 'seeded'
  if (!seeded) {
    await mkdir(worktreePath)
    await writeFile(dotGitPath, gitFileContent, { flag: 'wx' })
  }
  await refreshPreparationCheckoutIdentity(dstGitDir, worktreePath, options.signal)
  return seeded
}
