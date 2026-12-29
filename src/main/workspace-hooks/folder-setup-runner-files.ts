import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, readdir, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR } from '#shared/worktree/id'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'

const FOLDER_RUNNER_DIR = '.orca'
const RUNNER_DIR_PREFIX = 'setup-runner-'

// One directory per workspace, so removal deletes it without listing its siblings' runners.
function runnerDirName(worktreeId: string): string {
  if (worktreeId.startsWith('folder:')) {
    return `${RUNNER_DIR_PREFIX}group-${createHash('sha256').update(worktreeId).digest('hex')}`
  }
  const separatorIdx = worktreeId.lastIndexOf(FOLDER_WORKSPACE_INSTANCE_SEPARATOR)
  const instance =
    separatorIdx === -1
      ? 'root'
      : worktreeId.slice(separatorIdx + FOLDER_WORKSPACE_INSTANCE_SEPARATOR.length)
  return `${RUNNER_DIR_PREFIX}${instance.replace(/[^A-Za-z0-9-]/g, '_')}`
}

/** A fresh file per launch: workspaces share the folder, and bash/cmd re-read a runner by offset while it runs. */
export function newFolderSetupRunnerPath(
  folderPath: string,
  worktreeId: string,
  extension: 'sh' | 'cmd'
): string {
  return join(
    folderPath,
    FOLDER_RUNNER_DIR,
    runnerDirName(worktreeId),
    `${randomUUID()}.${extension}`
  )
}

const RUNNER_GITIGNORE = `${RUNNER_DIR_PREFIX}*\n.gitignore\n`

/** A folder may itself be a Git checkout; keep its runners out of `git status` without editing its files. */
export async function ignoreFolderSetupRunners(orcaDirFsPath: string): Promise<void> {
  await writeFile(join(orcaDirFsPath, '.gitignore'), RUNNER_GITIGNORE, {
    flag: 'wx'
  }).catch(() => undefined)
}

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const RUNNER_FILE = new RegExp(`^${UUID}\\.(sh|cmd)(\\.${UUID}\\.done(\\.tmp)?)?$`)

/** Drops the runners and ignore file Orca wrote in a Task Folder root's `.orca/`, leaving anything else. */
export async function removeTaskFolderSetupRunners(orcaDir: string): Promise<void> {
  const entries = await readdir(orcaDir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(RUNNER_DIR_PREFIX)) {
      continue
    }
    // Never recursive: if .orca/ is swapped mid-cleanup, only runner-named files can go.
    const runnerDir = join(orcaDir, entry.name)
    const runners = await readdir(runnerDir, { withFileTypes: true }).catch(() => [])
    for (const runner of runners) {
      if (runner.isFile() && RUNNER_FILE.test(runner.name)) {
        await unlink(join(runnerDir, runner.name)).catch(() => undefined)
      }
    }
    await rmdir(runnerDir).catch(() => undefined)
  }
  const gitignore = join(orcaDir, '.gitignore')
  const ignoreStat = await lstat(gitignore).catch(() => null)
  const ignoreText = ignoreStat?.isFile()
    ? await readFile(gitignore, 'utf-8').catch(() => null)
    : null
  if (ignoreText === RUNNER_GITIGNORE) {
    await unlink(gitignore).catch(() => undefined)
  }
}

/** Call after the workspace's processes stopped, so no running script loses its file. */
export async function removeFolderSetupRunnerFiles(
  folderPath: string,
  worktreeId: string
): Promise<void> {
  const dir = windowsFsPath(join(folderPath, FOLDER_RUNNER_DIR, runnerDirName(worktreeId)))
  await rm(dir, { recursive: true, force: true }).catch((error: unknown) => {
    console.warn(`[hooks] could not remove setup runners in ${dir}:`, error)
  })
}
