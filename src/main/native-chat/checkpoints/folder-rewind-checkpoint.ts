import { lstat, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { execFileCaptureToTermination } from '../../git/command-runner/process-capture/exec-file-capture'
import { isHostPathContainedIn } from './git-checkpoint-path-containment'
import {
  BASELINE_CAPTURE_BUDGET_MS,
  RESTORE_MUTATION_TIMEOUT_MS,
  type RewindFileRestoreOutcome
} from './rewind-checkpoint-budget'

export type FolderCheckpointWorkspace = { cwd: string; stateDirectory: string }

const MAX_SNAPSHOT_JSON = 5 * 1024 * 1024

async function resolveFolderTarget(workspace: FolderCheckpointWorkspace, checkpointCwd: string) {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new Error('Folder checkpoint helper unavailable')
  }
  const [cwd, stateDirectory, program] = await Promise.all([
    realpath(workspace.cwd),
    realpath(workspace.stateDirectory),
    import('../../ipc/filesystem/watcher-process/child-lifecycle/rust-sidecar-discovery').then(
      ({ installedRustSidecarPath }) => installedRustSidecarPath()
    )
  ])
  if (
    !program ||
    !path.isAbsolute(program) ||
    workspace.cwd !== checkpointCwd ||
    cwd !== checkpointCwd ||
    isHostPathContainedIn(cwd, stateDirectory) ||
    isHostPathContainedIn(stateDirectory, cwd)
  ) {
    throw new Error('Checkpoint directory is outside this workspace')
  }
  const [dir, state] = await Promise.all([
    lstat(cwd, { bigint: true }),
    stat(stateDirectory, { bigint: true })
  ])
  if (!dir.isDirectory() || dir.dev !== state.dev) {
    throw new Error('Checkpoint backup unavailable on this filesystem')
  }
  return { cwd, stateDirectory, program, identity: [String(dir.dev), String(dir.ino)] }
}

export async function readFolderCheckpoint(
  workspace: FolderCheckpointWorkspace,
  checkpointCwd: string,
  baseline: string | null,
  signal?: AbortSignal
): Promise<string> {
  const { cwd, program, identity } = await resolveFolderTarget(workspace, checkpointCwd)
  try {
    const { stdout } = await execFileCaptureToTermination(
      program,
      ['folder-checkpoint', baseline === null ? 'capture' : 'check', cwd, ...identity],
      {
        cwd,
        stdin: baseline ?? '',
        signal,
        timeout: BASELINE_CAPTURE_BUDGET_MS,
        maxBuffer: MAX_SNAPSHOT_JSON
      }
    )
    return stdout.toString()
  } catch {
    signal?.throwIfAborted()
    // A failed subprocess can carry partial checkpoint contents on its error's stdout.
    throw new Error('Could not read the folder checkpoint')
  }
}

export async function restoreFolderCheckpoint(
  workspace: FolderCheckpointWorkspace,
  checkpointCwd: string,
  baseline: string,
  warn: (backup: string) => void
): Promise<RewindFileRestoreOutcome> {
  const { cwd, stateDirectory, program, identity } = await resolveFolderTarget(
    workspace,
    checkpointCwd
  )
  const backup = await mkdtemp(path.join(stateDirectory, 'folder-rewind-backup-'))
  let output: string
  try {
    const { stdout } = await execFileCaptureToTermination(
      program,
      ['folder-checkpoint', 'restore', cwd, ...identity, backup],
      { cwd, stdin: baseline, timeout: RESTORE_MUTATION_TIMEOUT_MS, maxBuffer: 1024 }
    )
    output = stdout.toString().trim()
  } catch {
    // A lost helper can leave the only copy of a displaced file here.
    const files = await readdir(backup).catch(() => null)
    output = files && !files.includes('paths.json') ? 'refused' : 'unknown'
  }
  if (output === 'restored' || output === 'refused') {
    await rm(backup, { recursive: true, force: true }).catch(() => warn(backup))
    return output === 'restored' ? { ok: true } : { ok: false, reason: 'file-restore-failed' }
  }
  warn(backup)
  return { ok: false, reason: 'file-restore-failed', rollbackIncomplete: true }
}
