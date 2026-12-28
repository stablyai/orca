import { randomUUID } from 'node:crypto'
import { copyFile, rm, stat, utimes } from 'node:fs/promises'
import path from 'node:path'
import { toWindowsWslUncPath, toWslExecutionSpace } from '#shared/file-access/wsl-paths'
import {
  buildCheckpointEnv,
  CHECKPOINT_IDENTITY_ENV,
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { isGitAutocrlfActive } from './git-checkpoint-capture-config'
import { formatCheckpointCommitMessage } from './git-checkpoint-commit-metadata'
import { disableLfsFilterConfigArgs, readLfsFilterNames } from './git-checkpoint-lfs-filters'
import { stageCheckpointFilesLfsSafe } from './git-checkpoint-lfs-stage'
import { hasFlaggedIndexEntries, resolveHeadCommit } from './git-checkpoint-repo-probe'
import { captureHeadCheckpoint, resolveCleanHead } from './git-checkpoint-seed'

/** Capture a checkpoint inside WSL using a guest scratch index seeded from the user's index when safe. */
export async function captureWslCheckpoint(
  target: CheckpointGitTarget,
  checkpointRef: string,
  wslDistro: string
): Promise<{ commitOid: string; gitCommonDir: string | null }> {
  const revResult = await runCheckpointGit(
    target,
    ['rev-parse', '--git-common-dir', '--git-path', 'index', '--show-toplevel'],
    { allowNonZeroExit: true }
  )
  const revLines = revResult.exitCode === 0 ? revResult.stdout.split(/\r?\n/) : []
  const rawCommon = revLines[0] ?? ''
  const rawIndex = revLines[1] ?? ''
  const linuxCwd = toWslExecutionSpace(target.cwd)
  const topLevel = revLines[2] || linuxCwd
  // Git in the distro resolves relative paths against the Linux cwd, not a \\wsl.localhost UNC spelling.
  const resolveWslPath = (raw: string): string | null =>
    raw ? path.posix.resolve(linuxCwd, raw) : null
  const gitCommonDir = resolveWslPath(rawCommon)
  const wslUserIndex = resolveWslPath(rawIndex)
  const cleanHead = await resolveCleanHead(target)
  if (cleanHead !== null) {
    return {
      commitOid: await captureHeadCheckpoint(
        target,
        checkpointRef,
        cleanHead.head,
        cleanHead.lfsFilters
      ),
      gitCommonDir
    }
  }
  const [head, lfsFilters] = await Promise.all([
    resolveHeadCommit(target),
    readLfsFilterNames(target)
  ])
  const token = randomUUID()
  const tempIndex = `/tmp/orca-checkpoint-index-${token}`
  const tempLfs = `/tmp/orca-checkpoint-lfs-${token}`
  const hostTempIndex =
    process.platform === 'win32' ? toWindowsWslUncPath(tempIndex, wslDistro) : tempIndex
  const hostTempLfs =
    process.platform === 'win32' ? toWindowsWslUncPath(tempLfs, wslDistro) : tempLfs
  const env = buildCheckpointEnv({ ...CHECKPOINT_IDENTITY_ENV, GIT_INDEX_FILE: tempIndex })
  try {
    if (head) {
      let seeded = false
      if (wslUserIndex) {
        const autocrlf = await runCheckpointGit(target, ['config', '--get', 'core.autocrlf'], {
          allowNonZeroExit: true
        })
        if (
          !(
            autocrlf.exitCode === 0 &&
            isGitAutocrlfActive(autocrlf.stdout.trim() === '' ? null : autocrlf.stdout)
          ) &&
          !(await hasFlaggedIndexEntries(target).catch(() => true))
        ) {
          const hostUserIndex =
            process.platform === 'win32'
              ? toWindowsWslUncPath(wslUserIndex, wslDistro)
              : wslUserIndex
          try {
            const info = await stat(hostUserIndex)
            const indexTime = Math.floor((info.mtimeMs - 1) / 1000)
            if (indexTime > 0) {
              await copyFile(hostUserIndex, hostTempIndex)
              await runCheckpointGit(
                target,
                [
                  ...CHECKPOINT_INDEX_CONFIG,
                  ...disableLfsFilterConfigArgs(lfsFilters),
                  'read-tree',
                  '--reset',
                  'HEAD'
                ],
                { env, terminationBarrier: true }
              )
              await utimes(hostTempIndex, indexTime, indexTime)
              seeded = true
            }
          } catch {
            await rm(hostTempIndex, { force: true }).catch(() => {})
          }
        }
      }
      if (!seeded) {
        await runCheckpointGit(
          target,
          [
            ...CHECKPOINT_INDEX_CONFIG,
            ...disableLfsFilterConfigArgs(lfsFilters),
            'read-tree',
            'HEAD'
          ],
          { env, terminationBarrier: true }
        )
      }
    }
    await stageCheckpointFilesLfsSafe({
      target,
      topLevel,
      longPaths: [],
      privateLfs: tempLfs,
      sparseCheckout: false,
      updateOnly: false,
      exclusions: [],
      lfsFilters,
      env,
      terminationBarrier: true
    })
    const treeOid = (
      await runCheckpointGit(
        target,
        [...CHECKPOINT_INDEX_CONFIG, ...disableLfsFilterConfigArgs(lfsFilters), 'write-tree'],
        { env, terminationBarrier: true }
      )
    ).stdout.trim()
    if (!treeOid) {
      throw new Error('git write-tree returned an empty tree oid')
    }
    const commitArgs = ['commit-tree', treeOid, ...(head ? ['-p', head] : [])]
    const commitOid = (
      await runCheckpointGit(target, commitArgs, {
        env,
        stdin: `${formatCheckpointCommitMessage(checkpointRef, lfsFilters)}\n`,
        terminationBarrier: true
      })
    ).stdout.trim()
    await runCheckpointGit(target, ['update-ref', checkpointRef, commitOid], {
      terminationBarrier: true
    })
    return { commitOid, gitCommonDir }
  } finally {
    await Promise.all([
      rm(hostTempIndex, { force: true }).catch(() => {}),
      rm(`${hostTempIndex}.lock`, { force: true }).catch(() => {}),
      rm(hostTempLfs, { recursive: true, force: true }).catch(() => {})
    ])
  }
}
