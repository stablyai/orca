import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { decodeGitCQuotedPath } from '../../../shared/git/paths/git-cquoted-path'
import {
  buildCheckpointEnv,
  CHECKPOINT_INDEX_CONFIG,
  checkpointLongPathsArgs,
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { resolveCheckpointCommit, resolveLocalGitCommonDir } from './git-checkpoint-repo-probe'
import {
  hasTrackedFilesInCheckpoint,
  listCheckpointBlobOids,
  listCheckpointGitlinkPaths,
  listManualSparseSkipWorktreePaths,
  listPopulatedSubmodules,
  parseDiffFilesRaw
} from './git-checkpoint-restore-inspect'
import type { RawWorkspaceBackup } from './git-checkpoint-raw-backup'
export { copyGitCheckpointRefIfUnchanged, deleteGitCheckpointRefs } from './git-checkpoint-cleanup'

export async function hasGitCheckpointRef(
  target: CheckpointGitTarget,
  checkpointRef: string
): Promise<boolean> {
  return (await resolveCheckpointCommit(target, checkpointRef)) !== null
}

/** Discover exact untracked paths and atomically move them into `backup` (never deleting unbacked saves). */
async function cleanByAtomicMove(
  target: CheckpointGitTarget,
  longPaths: readonly string[],
  env: NodeJS.ProcessEnv,
  backup: RawWorkspaceBackup
): Promise<boolean> {
  const dryRun = await runCheckpointGit(
    target,
    [...longPaths, '-c', 'core.quotepath=false', 'clean', '-fdn', '--', '.'],
    { env: { ...env, LC_ALL: 'C' }, allowNonZeroExit: true }
  )
  if (dryRun.exitCode !== 0) {
    throw new Error(dryRun.stderr.trim() || 'Could not inspect untracked files during restore.')
  }
  const candidates: string[] = []
  for (const line of dryRun.stdout.split(/\r?\n/)) {
    const match = /^Would remove (.+)$/.exec(line)
    if (!match?.[1]) {
      continue
    }
    const decoded = decodeGitCQuotedPath(match[1])
    if (decoded.includes('\uFFFD')) {
      throw new Error('Cannot restore checkpoint with non-UTF-8 untracked path names.')
    }
    candidates.push(decoded)
  }
  let movedAny = false
  for (const candidate of candidates) {
    const outcome = await backup.moveOutPath(target.cwd, candidate, target.wslDistro)
    if (outcome === 'invalid') {
      throw new Error(`Could not move untracked path during restore: ${candidate}`)
    }
    if (outcome === 'moved') {
      movedAny = true
    }
  }
  return movedAny
}

export type RestoreGitCheckpointOptions = {
  includeSubmodules?: boolean
  backup?: RawWorkspaceBackup
}

/** Restore the working tree to `checkpointRef` using a private scratch index so `.git/index` and HEAD stay untouched. */
export async function restoreGitCheckpoint(
  target: CheckpointGitTarget,
  checkpointRef: string,
  options: RestoreGitCheckpointOptions = {}
): Promise<boolean> {
  const commitOid = await resolveCheckpointCommit(target, checkpointRef)
  if (!commitOid) {
    return false
  }
  const submodulesToRestore: { cwd: string; required: boolean }[] = []
  if (options.includeSubmodules !== false) {
    const [submodules, expectedGitlinks] = await Promise.all([
      listPopulatedSubmodules(target),
      listCheckpointGitlinkPaths(target, commitOid)
    ])
    const allSubmodules = new Set([...submodules, ...expectedGitlinks])
    // Preflight every expected submodule ref BEFORE mutating any parent files.
    for (const subCwd of allSubmodules) {
      const required = expectedGitlinks.has(subCwd)
      const hasRef = await hasGitCheckpointRef({ ...target, cwd: subCwd }, checkpointRef).catch(
        () => false
      )
      if (required && !hasRef) {
        throw new Error(`Missing submodule checkpoint ref for ${subCwd}`)
      }
      if (hasRef) {
        submodulesToRestore.push({ cwd: subCwd, required })
      }
    }
  }
  const longPaths = checkpointLongPathsArgs(target.wslDistro)
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const token = randomUUID()
  const localCommonDir = wslDistro ? null : await resolveLocalGitCommonDir(target.cwd)
  const tempIndex = wslDistro
    ? `/tmp/orca-restore-index-${token}`
    : path.join(localCommonDir ?? target.cwd, `orca-restore-index-${token}`)
  const scratchEnv = buildCheckpointEnv({ GIT_INDEX_FILE: tempIndex })
  const recreateWorkspace = async () =>
    wslDistro ? undefined : mkdir(target.cwd, { recursive: true })
  try {
    const topLevelResult = await runCheckpointGit(target, ['rev-parse', '--show-toplevel'])
    const topLevel = topLevelResult.stdout.replace(/\r?\n$/, '') || target.cwd
    const hasTracked = await hasTrackedFilesInCheckpoint(target, commitOid)
    const sparseConfig = hasTracked
      ? await runCheckpointGit(target, ['config', '--bool', 'core.sparseCheckout'], {
          allowNonZeroExit: true
        })
      : null
    const sparseCheckout = sparseConfig?.stdout.trim() === 'true'
    if (hasTracked) {
      await runCheckpointGit(
        target,
        sparseCheckout
          ? [
              ...CHECKPOINT_INDEX_CONFIG,
              '-c',
              'index.sparse=true',
              '-c',
              'advice.sparseIndexExpanded=false',
              'read-tree',
              '--reset',
              commitOid
            ]
          : [...CHECKPOINT_INDEX_CONFIG, 'read-tree', commitOid],
        { env: scratchEnv, terminationBarrier: true }
      )
      const rawLineConfig = ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false']
      // Refresh scratch-index stat data so diff-files and restore touch ONLY actually changed files.
      await runCheckpointGit(
        target,
        [
          ...CHECKPOINT_INDEX_CONFIG,
          ...longPaths,
          ...rawLineConfig,
          'update-index',
          '-q',
          '--refresh'
        ],
        { env: scratchEnv, allowNonZeroExit: true, terminationBarrier: true }
      )
      const diffRaw = await runCheckpointGit(
        target,
        [
          ...CHECKPOINT_INDEX_CONFIG,
          ...longPaths,
          ...rawLineConfig,
          'diff-files',
          '--raw',
          '-z',
          '--',
          '.'
        ],
        { env: scratchEnv, allowNonZeroExit: true }
      )
      if (diffRaw.exitCode !== 0) {
        throw new Error(
          diffRaw.stderr.trim() || 'Could not inspect the workspace for checkpoint restore.'
        )
      }
      const diffEntries = parseDiffFilesRaw(diffRaw.stdout)
      if (options.backup) {
        for (const entry of diffEntries) {
          await options.backup.capturePath(
            topLevel,
            entry.relFromTop,
            target.wslDistro,
            entry.expectedBlobOid,
            commitOid
          )
        }
        await options.backup.verifyPreRestoreUnchanged()
      }
      const restoreBase = [
        ...CHECKPOINT_INDEX_CONFIG,
        ...longPaths,
        ...rawLineConfig,
        'restore',
        '--no-recurse-submodules',
        '--source',
        commitOid,
        '--worktree',
        '--staged'
      ]
      if (diffEntries.length > 0) {
        // Restrict restore strictly to backed-up paths so concurrent saves to untouched files are never clobbered.
        await runCheckpointGit(
          target,
          [
            ...restoreBase,
            ...(sparseCheckout ? [] : ['--ignore-skip-worktree-bits']),
            '--pathspec-from-file=-',
            '--pathspec-file-nul'
          ],
          {
            env: scratchEnv,
            stdin: diffEntries.map((entry) => `:(top,literal)${entry.relFromTop}\0`).join(''),
            terminationBarrier: true
          }
        )
      }
      if (sparseCheckout && !wslDistro) {
        const manual = await listManualSparseSkipWorktreePaths(target, scratchEnv)
        if (manual.length > 0) {
          if (options.backup) {
            const oids = await listCheckpointBlobOids(
              { ...target, cwd: topLevel },
              commitOid,
              manual
            )
            for (const entry of manual) {
              await options.backup.capturePath(
                topLevel,
                entry,
                target.wslDistro,
                oids.get(entry),
                commitOid
              )
            }
            await options.backup.verifyPreRestoreUnchanged()
          }
          await runCheckpointGit(
            target,
            [
              ...restoreBase,
              '--ignore-skip-worktree-bits',
              '--pathspec-from-file=-',
              '--pathspec-file-nul'
            ],
            {
              env: scratchEnv,
              stdin: manual.map((entry) => `:(top,literal)${entry}\0`).join(''),
              terminationBarrier: true
            }
          )
        }
      }
    }
    await recreateWorkspace()
    if (options.backup) {
      // Removing a newly-created .gitignore can expose untracked files it hid; repeat up to 4 passes.
      let moved = await cleanByAtomicMove(target, longPaths, scratchEnv, options.backup)
      for (let pass = 1; pass < 4 && moved; pass++) {
        await recreateWorkspace()
        moved = await cleanByAtomicMove(target, longPaths, scratchEnv, options.backup)
      }
      if (moved) {
        await recreateWorkspace()
        const remaining = await runCheckpointGit(
          target,
          [...longPaths, 'clean', '-dn', '--', '.'],
          { env: { ...scratchEnv, LC_ALL: 'C' } }
        )
        if (/^Would remove /m.test(remaining.stdout)) {
          throw new Error('Could not clean the checkpoint workspace: untracked files remain.')
        }
      }
    } else {
      for (let pass = 0; pass < 4; pass++) {
        await recreateWorkspace()
        const cleaned = await runCheckpointGit(target, [...longPaths, 'clean', '-fd', '--', '.'], {
          env: { ...scratchEnv, LC_ALL: 'C' },
          allowNonZeroExit: true,
          terminationBarrier: true
        })
        if (cleaned.exitCode !== 0 || !/^Removing /m.test(cleaned.stdout)) {
          break
        }
      }
    }
    for (const sub of submodulesToRestore) {
      const subRestored = await restoreGitCheckpoint({ ...target, cwd: sub.cwd }, checkpointRef, {
        includeSubmodules: false,
        ...(options.backup ? { backup: options.backup } : {})
      })
      if (!subRestored && sub.required) {
        throw new Error(`Missing submodule checkpoint ref for ${sub.cwd}`)
      }
    }
    return true
  } finally {
    const hostTempIndex =
      wslDistro && process.platform === 'win32'
        ? toWindowsWslUncPath(tempIndex, wslDistro)
        : tempIndex
    await Promise.all([
      rm(hostTempIndex, { force: true }).catch(() => {}),
      rm(`${hostTempIndex}.lock`, { force: true }).catch(() => {})
    ])
  }
}
