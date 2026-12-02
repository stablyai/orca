import { existsSync, statSync } from 'node:fs'
import { lstat, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { normalizeRuntimePathSeparators } from '../../../../shared/file-access/cross-platform-path'
import {
  isWslUncPath,
  parseWslUncPath,
  toWindowsWslPath
} from '../../../../shared/file-access/wsl-paths'
import { scanGitMarkerSync } from './repo-git-marker-scan'
import { resolveRealPathSync } from '../../../../shared/file-access/real-path-sync'
import { extractExecError } from '../../command-runner/process-capture/exec-error'
import { isLocalGitRuntimeRouterInstalled } from '../../command-runner/host-routing/local-git-runtime-route'
import {
  gitRepoOutput,
  runGitRepoCommands,
  runGitRepoCommandsSync,
  type GitRepoCommands
} from './repo-detection-command'

type GitRepoProbeResult = 'repo' | 'not-repo' | 'indeterminate'
type GitRepoProbe = {
  result: GitRepoProbeResult
  insideWorkTree?: boolean
  gitDir?: string
  commonDir?: string
  ownershipError?: string
  discoveryMiss?: boolean
}

export type GitRepoAccess = {
  isRepo: boolean
  /** Git's safe.directory refusal; registering anyway would persist a project with no worktrees. */
  ownershipError?: string
}

export type GitRepoRegistrationInfo = GitRepoAccess & {
  rootPath: string
  /** Git toplevel of the main checkout when the path is a linked worktree. */
  mainRepoPath: string | null
}

let warnedMarkerFallbackThisSession = false

function* inspectGitRepoAccessCommands(path: string): GitRepoCommands<GitRepoAccess> {
  try {
    if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
      return { isRepo: false }
    }
  } catch {
    return { isRepo: false }
  }

  const probe = yield* probeGitRepo(path)
  return { isRepo: isGitRepoFromProbe(path, probe), ownershipError: probe.ownershipError }
}

function isGitRepoFromProbe(path: string, { result, ownershipError }: GitRepoProbe): boolean {
  if (result === 'repo') {
    return true
  }
  // Why: the .git marker would accept a repo Git refuses to operate on.
  if (result === 'not-repo' || ownershipError) {
    return false
  }

  const markerScan = scanGitMarkerSync(path)
  if (markerScan.status === 'valid' && !warnedMarkerFallbackThisSession) {
    warnedMarkerFallbackThisSession = true
    console.warn('[isGitRepo] git rev-parse could not confirm repo; accepted via .git marker', {
      path
    })
  }
  return markerScan.status === 'valid'
}

/** Only a clean pair of negative Git answers is a definitive non-repo. */
function* probeGitRepo(path: string, includeLocation = false): GitRepoCommands<GitRepoProbe> {
  try {
    const records = readGitPathOutput(
      yield* gitRepoOutput(
        [
          'rev-parse',
          '--is-inside-work-tree',
          '--is-bare-repository',
          ...(includeLocation ? ['--git-dir', '--git-common-dir'] : [])
        ],
        { cwd: path }
      )
    ).split('\n')
    const [insideWorkTree, bareRepo, gitDir, commonDir] = records
    const result =
      insideWorkTree === 'true' || bareRepo === 'true'
        ? 'repo'
        : insideWorkTree === 'false' && bareRepo === 'false'
          ? 'not-repo'
          : 'indeterminate'
    const location =
      includeLocation && insideWorkTree === 'true' && records.length !== 4
        ? yield* readGitRepoDirectories(path)
        : { gitDir, commonDir }
    return { result, insideWorkTree: insideWorkTree === 'true', ...location }
  } catch (error) {
    const { stderr } = extractExecError(error)
    const discoveryMiss =
      /^fatal: not a git repository \(or any (?:of the parent directories\): \.git\r?$|parent up to mount point )/m.test(
        stderr
      )
    return {
      result: 'indeterminate',
      ownershipError: readGitOwnershipError(path, stderr),
      discoveryMiss
    }
  }
}

export async function hasConfirmedNoGitRepository(path: string): Promise<boolean> {
  const probe = await runGitRepoCommands(probeGitRepo(path))
  if (!probe.discoveryMiss || !(await stat(path).catch(() => null))?.isDirectory()) {
    return false
  }

  // Git can report a discovery miss for damaged metadata. Keep dangling symlinks and unreadable entries too.
  const [dotGit, head, objects, refs] = await Promise.all(
    ['.git', 'HEAD', 'objects', 'refs'].map(async (name) => {
      try {
        await lstat(join(path, name))
        return true
      } catch (error) {
        return !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
      }
    })
  )
  return !dotGit && !head && !(objects && refs)
}

function readGitOwnershipError(path: string, stderr: string): string | undefined {
  // Why: detection runs host Git, but with WSL hosts the project may run a distro's Git that trusts it.
  if (isLocalGitRuntimeRouterInstalled() || isWslUncPath(path)) {
    return undefined
  }
  const fatal = /^fatal: /m.exec(stderr)
  const message = fatal ? stderr.slice(fatal.index + fatal[0].length).trimEnd() : ''
  // Current "dubious ownership" and 2022 "unsafe repository" refusals both end with this command.
  return message.includes('git config --global --add safe.directory') ? `Git ${message}` : undefined
}

function* inspectGitRepoForRegistrationCommands(
  path: string
): GitRepoCommands<GitRepoRegistrationInfo> {
  try {
    if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
      return { isRepo: false, rootPath: path, mainRepoPath: null }
    }
  } catch {
    return { isRepo: false, rootPath: path, mainRepoPath: null }
  }
  const probe = yield* probeGitRepo(path)
  const isRepo = isGitRepoFromProbe(path, probe)
  let rootPath = path
  let mainRepoPath: string | null = null
  if (isRepo && probe.insideWorkTree) {
    try {
      const records = readGitPathOutput(
        yield* gitRepoOutput(
          [
            'rev-parse',
            '--is-inside-work-tree',
            '--show-toplevel',
            '--git-dir',
            '--git-common-dir'
          ],
          { cwd: path }
        )
      ).split('\n')
      const [insideWorkTree, toplevel, gitDir, commonDir] = records
      if (insideWorkTree === 'true') {
        // Newlines in paths make the combined records ambiguous.
        const location =
          records.length === 4 && toplevel && gitDir && commonDir
            ? { toplevel, gitDir, commonDir }
            : {
                toplevel: readGitPathOutput(
                  yield* gitRepoOutput(['rev-parse', '--show-toplevel'], { cwd: path })
                ),
                ...(yield* readGitRepoDirectories(path))
              }
        if (location.toplevel) {
          rootPath = normalizeGitRepoRootForInputPath(path, location.toplevel)
          const mainCheckout = mainRepoPathFromProbe(path, {
            result: 'repo',
            insideWorkTree: true,
            ...location
          })
          mainRepoPath = mainCheckout ? yield* getGitRepoRootCommands(mainCheckout) : null
        } else {
          rootPath = rootPathFromMarker(path)
        }
      } else {
        rootPath = rootPathFromMarker(path)
      }
    } catch {
      rootPath = rootPathFromMarker(path)
    }
  } else if (isRepo) {
    rootPath = rootPathFromMarker(path)
  }
  return { isRepo, ownershipError: probe.ownershipError, rootPath, mainRepoPath }
}

function* getGitRepoRootCommands(path: string): GitRepoCommands<string> {
  try {
    if (!existsSync(path) || !statSync(path).isDirectory()) {
      return path
    }
    // A bare repo has no toplevel; keep its marker fallback separate from the boolean probes.
    const output = yield* gitRepoOutput(['rev-parse', '--is-inside-work-tree', '--show-toplevel'], {
      cwd: path
    })
    const firstNewline = output.indexOf('\n')
    if (firstNewline !== -1 && output.slice(0, firstNewline).trim() === 'true') {
      const toplevel = readGitPathOutput(output.slice(firstNewline + 1))
      if (toplevel) {
        return normalizeGitRepoRootForInputPath(path, toplevel)
      }
    }
  } catch {}
  return rootPathFromMarker(path)
}

function readGitPathOutput(output: string): string {
  return output.endsWith('\n') ? output.slice(0, -1) : output
}

function* readGitRepoDirectories(
  path: string
): GitRepoCommands<Pick<GitRepoProbe, 'gitDir' | 'commonDir'>> {
  return {
    gitDir: readGitPathOutput(yield* gitRepoOutput(['rev-parse', '--git-dir'], { cwd: path })),
    commonDir: readGitPathOutput(
      yield* gitRepoOutput(['rev-parse', '--git-common-dir'], { cwd: path })
    )
  }
}

function rootPathFromMarker(path: string): string {
  const markerScan = scanGitMarkerSync(path)
  if (markerScan.status === 'valid') {
    return normalizeGitRepoRootForInputPath(path, markerScan.rootPath)
  }
  return path
}

function canonicalizeGitDirPath(path: string): string {
  return resolveRealPathSync(path) ?? path
}

/** Return the main-checkout path only when `path` is a linked worktree. */
function* getLinkedWorktreeMainRepoRootCommands(path: string): GitRepoCommands<string | null> {
  try {
    if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
      return null
    }
    const mainRepoPath = mainRepoPathFromProbe(path, yield* probeGitRepo(path, true))
    return mainRepoPath ? yield* getGitRepoRootCommands(mainRepoPath) : null
  } catch {
    return null
  }
}

function mainRepoPathFromProbe(path: string, probe: GitRepoProbe): string | null {
  if (!probe.insideWorkTree || !probe.gitDir || !probe.commonDir) {
    return null
  }
  const absoluteCommonDir = canonicalizeGitDirPath(resolve(path, probe.commonDir))
  if (
    canonicalizeGitDirPath(resolve(path, probe.gitDir)) === absoluteCommonDir ||
    basename(absoluteCommonDir) !== '.git'
  ) {
    return null
  }
  return dirname(absoluteCommonDir)
}

export function normalizeGitRepoRootForInputPath(inputPath: string, rootPath: string): string {
  const inputWsl = parseWslUncPath(inputPath)
  if (inputWsl && rootPath.startsWith('/')) {
    // Why: persist the UNC root so later Git calls keep routing through the WSL runner.
    return toWindowsWslPath(rootPath, inputWsl.distro)
  }
  // Why: on POSIX a backslash is a filename character, and git already reports `/` separators.
  return process.platform === 'win32' ? normalizeRuntimePathSeparators(rootPath) : rootPath
}

export function isGitRepo(path: string): boolean {
  return runGitRepoCommandsSync(inspectGitRepoAccessCommands(path)).isRepo
}

export function inspectGitRepoAccessAsync(path: string): Promise<GitRepoAccess> {
  return runGitRepoCommands(inspectGitRepoAccessCommands(path))
}

export function inspectGitRepoForRegistration(path: string): GitRepoRegistrationInfo {
  return runGitRepoCommandsSync(inspectGitRepoForRegistrationCommands(path))
}

export function inspectGitRepoForRegistrationAsync(path: string): Promise<GitRepoRegistrationInfo> {
  return runGitRepoCommands(inspectGitRepoForRegistrationCommands(path))
}

export function getGitRepoRoot(path: string): string {
  return runGitRepoCommandsSync(getGitRepoRootCommands(path))
}

export function getGitRepoRootAsync(path: string): Promise<string> {
  return runGitRepoCommands(getGitRepoRootCommands(path))
}

export function getLinkedWorktreeMainRepoRoot(path: string): string | null {
  return runGitRepoCommandsSync(getLinkedWorktreeMainRepoRootCommands(path))
}
