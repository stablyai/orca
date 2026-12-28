import { randomUUID } from 'node:crypto'
import { lstat, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import { checkpointWslDistro, type CheckpointGitTarget } from './git-checkpoint-env'
import { toHostFsPath } from './git-checkpoint-path-containment'
import { resolveLocalGitCommonDir } from './git-checkpoint-repo-probe'
import { readWslRepositoryPaths } from './git-checkpoint-wsl-paths'
import type { RewindCheckpointRow } from './rewind-checkpoint-storage'

type CheckpointWorkspace = Pick<RewindCheckpointRow, 'cwd' | 'wslDistro' | 'gitCommonDir'>

/** The workspace spelled so this computer can open it: Windows cannot follow a distro's symlinks. */
export async function resolveOpenableWorkspace(
  target: CheckpointGitTarget
): Promise<Pick<CheckpointWorkspace, 'cwd' | 'gitCommonDir'>> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  if (!wslDistro) {
    return { cwd: target.cwd, gitCommonDir: await resolveLocalGitCommonDir(target.cwd) }
  }
  const { folder, gitCommonDir } = await readWslRepositoryPaths(target)
  return { cwd: folder ? toHostFsPath(folder, wslDistro) : target.cwd, gitCommonDir }
}

/** Folders outside the workspace files, best first, and the first of them on the workspace's device. */
async function findScratchRoots(
  row: CheckpointWorkspace
): Promise<{ candidates: string[]; sameDevice: string | undefined }> {
  const wslDistro = checkpointWslDistro(row.cwd, row.wslDistro)
  const toHostWsl = (p: string): string =>
    wslDistro && process.platform === 'win32' && p.startsWith('/')
      ? toWindowsWslUncPath(p, wslDistro)
      : p
  const hostCwd = toHostWsl(row.cwd)
  const localCommon = wslDistro ? null : await resolveLocalGitCommonDir(row.cwd)
  const rawCandidates = wslDistro
    ? [row.gitCommonDir ? toHostWsl(row.gitCommonDir) : null, toHostWsl('/tmp'), tmpdir()]
    : [localCommon, row.gitCommonDir, tmpdir()]
  const candidates = rawCandidates.filter(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0
  )
  try {
    const cwdDev = (await stat(hostCwd, { bigint: true })).dev
    for (const candidate of candidates) {
      try {
        if ((await stat(candidate, { bigint: true })).dev === cwdDev) {
          return { candidates, sameDevice: candidate }
        }
      } catch {
        // Try next candidate.
      }
    }
  } catch {
    // The workspace's device is unknown.
  }
  return { candidates, sameDevice: undefined }
}

export async function resolveSameDeviceBackupRoot(row: CheckpointWorkspace): Promise<string> {
  const { candidates, sameDevice } = await findScratchRoots(row)
  return sameDevice ?? candidates[0] ?? tmpdir()
}

/**
 * The time by the clock that stamps the workspace's files, which in WSL or on a network drive is
 * not this computer's. Null when it cannot be read.
 */
export async function readWorkspaceClockMs(row: CheckpointWorkspace): Promise<number | null> {
  try {
    const { sameDevice } = await findScratchRoots(row)
    if (sameDevice === undefined) {
      return null
    }
    const probe = path.join(sameDevice, `orca-checkpoint-clock-${randomUUID()}.lock`)
    try {
      await writeFile(probe, '', { flag: 'wx' })
      return (await lstat(probe)).mtimeMs
    } finally {
      await rm(probe, { force: true }).catch(() => {})
    }
  } catch {
    return null
  }
}
