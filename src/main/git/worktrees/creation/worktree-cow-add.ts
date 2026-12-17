import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveGitMetadataPath } from '../../../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../../../shared/git/metadata/gitdir-marker-payload'
import { createWorktreePreparationLockReason } from '../../../../shared/worktree/creation/create-preparation'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  getErrorCode,
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  type AddWorktreeOptions,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import { runWorktreeAddWithMissingRegistrationRecovery } from './worktree-add-missing-registration'
import { trySeedWorktreeFromReadyCowTemplate } from './worktree-cow-template'
import { readCowTemplateMachineIdentity } from './worktree-cow-template-registry'
import { refreshPreparationCheckoutIdentity } from './worktree-preparation-lock'

function createPathExistsError(message: string): Error {
  return Object.assign(new Error(message), { code: 'EEXIST' })
}

/** Register a worktree via `--no-checkout --lock` and materialize its working tree from a CoW template. */
export async function addWorktreeWithCowTemplate(args: {
  repoPath: string
  workspaceRoot: string
  worktreePath: string
  branch: string
  base?: { effectiveBase?: string; effectiveBaseOid?: string; startPoint?: string }
  gitAddArgs: readonly string[]
  checkoutWorkersArgs: Promise<readonly string[]> | readonly string[]
  onCheckoutStderr?: (chunk: string) => void
  options: AddWorktreeOptions
}): Promise<void> {
  const {
    repoPath,
    workspaceRoot,
    worktreePath,
    branch,
    base,
    gitAddArgs,
    checkoutWorkersArgs,
    onCheckoutStderr,
    options
  } = args
  // Use Orca's PID+machine lock reason so concurrent prune skips it while crash recovery can reclaim it.
  const lockReason = createWorktreePreparationLockReason(
    randomUUID(),
    await readCowTemplateMachineIdentity()
  )
  const addIndex = gitAddArgs.indexOf('add')
  const noCheckoutArgs = [
    ...gitAddArgs.slice(0, addIndex + 1),
    '--no-checkout',
    '--lock',
    '--reason',
    lockReason,
    ...gitAddArgs.slice(addIndex + 1)
  ]
  await runWorktreeAddWithMissingRegistrationRecovery({
    repoPath,
    worktreePath,
    branch,
    base,
    addArgs: noCheckoutArgs,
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
    if (dstGitDir && (targetHead.length === 40 || targetHead.length === 64)) {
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
        branch,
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
      // Match `git worktree add`, which always runs `reset --hard --no-recurse-submodules`.
      await gitExecFileAsync(
        [...(await checkoutWorkersArgs), 'reset', '--hard', '--no-recurse-submodules'],
        {
          ...gitExecOptions(worktreePath, options),
          admissionClass: 'checkout',
          timeout: resolveWorktreeAddTimeoutMs(),
          ...(onCheckoutStderr ? { onStderr: onCheckoutStderr } : {})
        }
      )
    }
    await (dstGitDir
      ? unlink(join(dstGitDir, 'locked')).catch((error: unknown) => {
          if (getErrorCode(error) !== 'ENOENT') {
            throw error
          }
        })
      : gitExecFileAsync(['worktree', 'unlock', worktreePath], gitExecOptions(repoPath, options)))
  } catch (materializeError) {
    // Clean up the registered worktree (and brand-new branch) on failure; never delete a foreign target dir.
    const cleanupOpts = gitExecOptions(repoPath, { ...options, signal: undefined })
    await (targetExistsRace && dstGitDir
      ? rm(dstGitDir, { recursive: true, force: true }).catch(() => {})
      : gitExecFileAsync(
          ['worktree', 'remove', '--force', '--force', worktreePath],
          cleanupOpts
        ).catch(() => {}))
    if (!options.checkoutExistingBranch) {
      await gitExecFileAsync(['branch', '-D', '--', branch], cleanupOpts).catch(() => {})
    }
    throw materializeError
  }

  // Run post-checkout outside rollback: native `git worktree add` keeps the worktree when the hook fails.
  if (targetHead.length === 40 || targetHead.length === 64) {
    const nullOid = '0'.repeat(targetHead.length)
    await gitExecFileAsync(
      ['hook', 'run', '--ignore-missing', 'post-checkout', '--', nullOid, targetHead, '1'],
      {
        ...gitExecOptions(worktreePath, options),
        timeout: resolveWorktreeAddTimeoutMs()
      }
    )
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
    branch: null,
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
