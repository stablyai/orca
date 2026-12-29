/**
 * Converts a WSL-runtime project on a Windows drive (`C:\…`) to Windows Git, keeping its terminals
 * and agents in WSL (`windows-git`), or to the Windows runtime outright (`windows`). Paths, worktree
 * ids, chats and live terminals are untouched. Refused when Windows Git couldn't safely own the
 * repo's worktrees.
 */
import { win32 } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import type { ProjectExecutionRuntimeResolution } from '../../../shared/execution-host/project-execution-runtime'
import type { Project } from '../../../shared/project/project-types'
import {
  projectRunsWindowsGit,
  type LocalWindowsRuntimePreference
} from '../../../shared/execution-host/project-runtime-preference'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  isForeignLink,
  WorktreeLinksUnreadableError
} from '../../git/worktrees/removal/worktree-prune-guard'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { convertedWslAuthoredWorktreePaths } from './wsl-drive-converted-worktree-links'
import type {
  WslDriveProjectBlocker,
  WslDriveProjectConversionResult,
  WslDriveProjectPreview,
  WslDriveProjectTarget
} from '../../../shared/wsl-move/wsl-drive-project-types'

/** Windows Git only: the runner never routes through WSL. */
export type WindowsGitRunner = (args: string[], cwd: string) => Promise<string>

export type WslDriveProjectDeps = {
  getProjects: () => readonly Project[]
  getRepos: () => readonly Repo[]
  resolveRuntime: (project: Project) => ProjectExecutionRuntimeResolution
  runWindowsGit: WindowsGitRunner
  /** The `gitdir` link of each linked worktree under `<commonDir>/worktrees`. */
  readWorktreeLinks: (commonDir: string) => Promise<string[]>
  /** The same with each worktree's record folder (`entry`). */
  readWorktreeRecords?: (commonDir: string) => Promise<{ entry: string; link: string }[]>
  /** Whether a drive-letter path's drive was last known mapped to a distro share; never reads it. */
  driveMapsIntoWsl?: (path: string) => boolean
}

export async function previewWslDriveProjectWindowsGit(
  deps: WslDriveProjectDeps,
  projectId: string,
  target: WslDriveProjectTarget = 'windows-git'
): Promise<WslDriveProjectPreview> {
  const project = deps.getProjects().find((entry) => entry.id === projectId)
  if (!project) {
    throw new Error('wsl_drive_project_missing')
  }
  const preview: WslDriveProjectPreview = { projectId, distro: null, repos: [], blockers: [] }
  const runtime = deps.resolveRuntime(project)
  if (runtime.status === 'repair-required') {
    // Leaving WSL needs no working distro, so only the WSL Git route waits for a repair.
    if (target === 'windows-git') {
      preview.blockers.push({ kind: 'runtime-needs-repair' })
      return preview
    }
    preview.distro = runtime.repair.preferredRuntime.distro
  } else if (
    runtime.runtime.kind !== 'wsl' ||
    (target === 'windows-git' && runtime.runtime.git === 'windows-host')
  ) {
    preview.blockers.push({ kind: 'not-wsl-runtime' })
    if (target === 'windows') {
      preview.blockers.push(...(await linksLeftFromWsl(deps, project)))
    }
    return preview
  } else {
    preview.distro = runtime.runtime.distro
  }
  // Folder repos run no Git, so the Git choice never reaches them; another host's repo ignores this computer's runtime.
  const repos = deps
    .getRepos()
    .filter(
      (repo) =>
        project.sourceRepoIds.includes(repo.id) &&
        !isFolderRepo(repo) &&
        (target === 'windows-git' || isRepoOnCatalogHost(repo))
    )
  for (const repo of repos) {
    if (
      !isRepoOnCatalogHost(repo) ||
      !isWindowsDrivePath(repo.path) ||
      deps.driveMapsIntoWsl?.(repo.path) === true
    ) {
      preview.blockers.push({ kind: 'not-windows-drive', repoId: repo.id })
      continue
    }
    if (repo.worktreeBasePath && isWslUncPath(repo.worktreeBasePath)) {
      preview.blockers.push({ kind: 'worktree-folder-in-distro', repoId: repo.id })
    }
  }
  if (preview.blockers.length > 0) {
    return preview
  }
  if (!(await windowsGitAvailable(deps.runWindowsGit, repos[0]?.path))) {
    preview.blockers.push({ kind: 'windows-git-missing' })
    return preview
  }
  // Already on Git for Windows: the conversion's pair view, so inert records and converted pairs aren't listed.
  // From the saved preference, as Repair decides it: a missing distro's runtime names no Git.
  const converted = projectRunsWindowsGit(project)
  for (const repo of repos) {
    try {
      const wslAuthored = converted
        ? await convertedWslAuthoredWorktreePaths(deps, repo.path)
        : await wslAuthoredWorktreePaths(deps, repo.path)
      if (wslAuthored.length > 0) {
        preview.blockers.push({
          kind: 'wsl-authored-worktrees',
          repoId: repo.id,
          paths: wslAuthored
        })
      }
    } catch (error) {
      if (!(error instanceof WorktreeLinksUnreadableError)) {
        throw error
      }
      preview.blockers.push({
        kind: 'worktree-links-unreadable',
        repoId: repo.id,
        path: error.adminPath
      })
    }
    preview.repos.push(await readRepoLineEndings(deps.runWindowsGit, repo))
  }
  return preview
}

/**
 * `alignLineEndings` writes Windows Git's `core.autocrlf=true` into the repo, so plain WSL Git in
 * the project's terminals stops seeing every file as modified and committing CRLF. Opt-in: it
 * writes to the user's repo. Never `core.checkStat`, which hides same-size edits from Windows Git.
 * The `windows` target never writes here: the caller aligns only once the runtime is saved.
 */
export async function convertWslDriveProjectToWindowsGit(
  deps: WslDriveProjectDeps,
  projectId: string,
  options: { alignLineEndings: boolean; target?: WslDriveProjectTarget }
): Promise<WslDriveProjectConversionResult> {
  const target = options.target ?? 'windows-git'
  const preview = await previewWslDriveProjectWindowsGit(deps, projectId, target)
  if (target === 'windows' && isAlreadyWindows(preview)) {
    // A repeated click (or a second window) finds it done; nothing is written again.
    return { ok: true, preference: { kind: 'windows-host' }, alignedLineEndingRepoIds: [] }
  }
  // Explicit, not inherit-global: a global WSL default would otherwise pull the project back.
  const preference: LocalWindowsRuntimePreference | null =
    target === 'windows'
      ? { kind: 'windows-host' }
      : preview.distro
        ? { kind: 'wsl', distro: preview.distro, git: 'windows-host' }
        : null
  if (preview.blockers.length > 0 || !preference) {
    return { ok: false, blockers: preview.blockers }
  }
  const alignedLineEndingRepoIds =
    options.alignLineEndings && target === 'windows-git'
      ? await alignRepoLineEndings(deps.runWindowsGit, preview.repos)
      : []
  return { ok: true, preference, alignedLineEndingRepoIds }
}

type LineEndingDeps = Pick<
  WslDriveProjectDeps,
  'getProjects' | 'getRepos' | 'runWindowsGit' | 'driveMapsIntoWsl'
>

/** The repos whose `core.autocrlf` couldn't be read or written; the others were done. */
export class LineEndingsNotSetError extends Error {
  constructor(
    readonly repoPaths: string[],
    options: ErrorOptions
  ) {
    super(`${repoPaths.join(', ')}: ${errorMessage(options.cause)}`, options)
  }
}

/** The opt-in line-ending write once the project's Git is saved; one repo's failure stops no other. */
export async function alignWslDriveProjectLineEndings(
  deps: LineEndingDeps,
  projectId: string
): Promise<string[]> {
  const project = deps.getProjects().find((entry) => entry.id === projectId)
  if (!project) {
    throw new Error('wsl_drive_project_missing')
  }
  const repos = localWindowsDriveRepos(deps, project)
  const aligned: string[] = []
  const failed: string[] = []
  let cause: unknown
  for (const repo of repos) {
    try {
      const preview = await readRepoLineEndings(deps.runWindowsGit, repo, true)
      aligned.push(...(await alignRepoLineEndings(deps.runWindowsGit, [preview])))
    } catch (error) {
      failed.push(repo.path)
      cause ??= error
    }
  }
  if (failed.length > 0) {
    throw new LineEndingsNotSetError(failed, { cause })
  }
  return aligned
}

async function readRepoLineEndings(
  run: WindowsGitRunner,
  repo: Repo,
  strict = false
): Promise<WslDriveProjectPreview['repos'][number]> {
  const [windowsAutocrlf, localAutocrlf] = await Promise.all([
    readConfig(run, repo.path, [], strict),
    readConfig(run, repo.path, ['--local'], strict)
  ])
  return { repoId: repo.id, path: repo.path, windowsAutocrlf, localAutocrlf }
}

async function alignRepoLineEndings(
  run: WindowsGitRunner,
  repos: readonly WslDriveProjectPreview['repos'][number][]
): Promise<string[]> {
  const aligned: string[] = []
  for (const repo of repos) {
    if (repo.windowsAutocrlf === 'true' && repo.localAutocrlf === null) {
      await run(['config', '--local', 'core.autocrlf', 'true'], repo.path)
      aligned.push(repo.repoId)
    }
  }
  return aligned
}

function isAlreadyWindows(preview: WslDriveProjectPreview): boolean {
  return preview.blockers[0]?.kind === 'not-wsl-runtime'
}

/** Worktrees WSL Git linked in a project that has left WSL since. Best effort: they block nothing. */
async function linksLeftFromWsl(
  deps: WslDriveProjectDeps,
  project: Project
): Promise<WslDriveProjectBlocker[]> {
  const found: WslDriveProjectBlocker[] = []
  for (const repo of localWindowsDriveRepos(deps, project)) {
    try {
      const paths = await convertedWslAuthoredWorktreePaths(deps, repo.path)
      if (paths.length > 0) {
        found.push({ kind: 'wsl-authored-worktrees', repoId: repo.id, paths })
      }
    } catch (error) {
      console.warn('[wsl-drive-project] Could not read the worktree links:', repo.id, error)
    }
  }
  return found
}

function localWindowsDriveRepos(
  deps: Pick<WslDriveProjectDeps, 'getRepos' | 'driveMapsIntoWsl'>,
  project: Project
): Repo[] {
  return deps
    .getRepos()
    .filter(
      (repo) =>
        project.sourceRepoIds.includes(repo.id) &&
        !isFolderRepo(repo) &&
        isRepoOnCatalogHost(repo) &&
        isWindowsDrivePath(repo.path) &&
        deps.driveMapsIntoWsl?.(repo.path) !== true
    )
}

function isWindowsDrivePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path)
}

export async function windowsGitAvailable(
  run: WindowsGitRunner,
  cwd: string | undefined
): Promise<boolean> {
  if (!cwd) {
    return true
  }
  try {
    await run(['--version'], cwd)
    return true
  } catch {
    return false
  }
}

/**
 * Linked worktrees whose recorded link is a Linux path, i.e. WSL Git wrote it. Read from the link
 * files themselves: Windows Git may print a Linux path as a drive path under the current drive.
 */
export async function wslAuthoredWorktreePaths(
  deps: Pick<WslDriveProjectDeps, 'runWindowsGit' | 'readWorktreeLinks'>,
  repoPath: string
): Promise<string[]> {
  const commonDir = (await deps.runWindowsGit(['rev-parse', '--git-common-dir'], repoPath)).trim()
  const resolvedCommonDir = win32.resolve(repoPath, commonDir)
  let links: string[]
  try {
    links = await deps.readWorktreeLinks(resolvedCommonDir)
  } catch (error) {
    // Only filesystem/IO read failures carry an error code; let programming bugs propagate.
    if (getErrorCode(error) === undefined) {
      throw error
    }
    throw new WorktreeLinksUnreadableError(win32.join(resolvedCommonDir, 'worktrees'), {
      cause: error
    })
  }
  return links
    .filter((link) => isForeignLink(link, false))
    .map((link) => link.replace(/\/\.git$/, ''))
}

async function readConfig(
  run: WindowsGitRunner,
  repoPath: string,
  scope: string[],
  strict: boolean
): Promise<string | null> {
  try {
    const value = (await run(['config', ...scope, '--get', 'core.autocrlf'], repoPath)).trim()
    return value || null
  } catch (error) {
    // Exit 1 means unset.
    if (strict && !(error instanceof Error && 'code' in error && error.code === 1)) {
      throw error
    }
    return null
  }
}
