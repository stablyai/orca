import { randomUUID } from 'node:crypto'
import { lstat, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { checkpointWslDistro, type CheckpointGitTarget } from './git-checkpoint-env'
import { toHostFsPath } from './git-checkpoint-path-containment'
import {
  resolveCheckpointGitCommonDir,
  resolveLocalGitCommonDir
} from './git-checkpoint-repo-probe'
import { readWslRepositoryPaths } from './git-checkpoint-wsl-paths'
import type { RewindCheckpointRow } from './rewind-checkpoint-storage'

type CheckpointWorkspace = Pick<RewindCheckpointRow, 'cwd' | 'wslDistro' | 'gitCommonDir'>

/** The Linux path a chat's folder spells, or null for one that Windows opens itself, as `C:\app`. */
function distroSpelledFolder({ cwd, wslDistro }: CheckpointGitTarget): string | null {
  return parseWslPath(cwd)?.linuxPath ?? (wslDistro && cwd.startsWith('/') ? cwd : null)
}

/**
 * The workspace spelled so this computer can open it: Windows cannot follow a distro's symlinks.
 * `linkedFolder` is where such symlinks lead. Throws when Git can't tell.
 */
export async function resolveOpenableWorkspace(
  target: CheckpointGitTarget
): Promise<Pick<CheckpointWorkspace, 'cwd' | 'gitCommonDir'> & { linkedFolder: string | null }> {
  const spelled = distroSpelledFolder(target)
  if (spelled === null) {
    const gitCommonDir = await resolveCheckpointGitCommonDir(target).catch(() => null)
    return { cwd: target.cwd, gitCommonDir, linkedFolder: null }
  }
  const { folder, gitCommonDir } = await readWslRepositoryPaths(target)
  if (folder === null) {
    throw new Error('Git did not report the workspace folder in the distro.')
  }
  if (folder === path.posix.resolve(spelled)) {
    return { cwd: target.cwd, gitCommonDir, linkedFolder: null }
  }
  const cwd = toHostFsPath(folder, checkpointWslDistro(target.cwd, target.wslDistro))
  return { cwd, gitCommonDir, linkedFolder: folder }
}

/** The folder a rewind may write to, refused when a distro's symlinks may lead elsewhere by now. */
export async function resolveRewindWorkspace(
  row: RewindCheckpointRow,
  target: CheckpointGitTarget
): Promise<{ cwd: string } | { refusal: 'folder-changed' | 'file-restore-failed' }> {
  if (distroSpelledFolder(target) === null) {
    return { cwd: target.cwd }
  }
  const workspace = await resolveOpenableWorkspace(target).catch(() => null)
  if (!workspace) {
    return { refusal: 'file-restore-failed' }
  }
  if (workspace.linkedFolder !== (row.folderTarget ?? null)) {
    return { refusal: 'folder-changed' }
  }
  // Without the clock the restore could delete files that are older than the checkpoint.
  return workspace.linkedFolder !== null && typeof row.workspaceClockMs !== 'number'
    ? { refusal: 'file-restore-failed' }
    : { cwd: workspace.cwd }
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
