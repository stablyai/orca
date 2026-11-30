import { statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { normalizeRuntimePathSeparators } from '../../../../shared/file-access/cross-platform-path'
import { resolveRealPathSync } from '../../../../shared/file-access/real-path-sync'
import {
  isWslUncPath,
  parseWslUncPath,
  toWindowsWslPath
} from '../../../../shared/file-access/wsl-paths'
import { gitExecFileSync } from '../../command-runner/git-exec-file-sync'
import { extractExecError } from '../../command-runner/process-capture/exec-error'
import { isLocalGitRuntimeRouterInstalled } from '../../command-runner/host-routing/local-git-runtime-route'
import { scanGitMarkerSync } from './repo-git-marker-scan'
import {
  gitRepoIsDirectory,
  gitRepoOutput,
  gitRepoResolveRealPath,
  gitRepoScanMarker,
  runGitRepoCommands,
  type GitRepoCommands
} from './repo-detection-command'

type GitRepoProbeResult = 'repo' | 'not-repo' | 'indeterminate'
type GitRepoProbe = {
  result: GitRepoProbeResult
  insideWorkTree?: boolean
  gitDir?: string
  commonDir?: string
  ownershipError?: string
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
  if (!(yield* gitRepoIsDirectory(path))) {
    return { isRepo: false }
  }

  const probe = yield* probeGitRepo(path)
  return { isRepo: yield* isGitRepoFromProbe(path, probe), ownershipError: probe.ownershipError }
}

function* isGitRepoFromProbe(
  path: string,
  { result, ownershipError }: GitRepoProbe
): GitRepoCommands<boolean> {
  if (result === 'repo') {
    return true
  }
  // Why: the .git marker would accept a repo Git refuses to operate on.
  if (result === 'not-repo' || ownershipError) {
    return false
  }

  const markerScan = yield* gitRepoScanMarker(path)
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
    return { result: 'indeterminate', ownershipError: readGitOwnershipError(path, error) }
  }
}

function readGitOwnershipError(path: string, error: unknown): string | undefined {
  // Why: detection runs host Git, but with WSL hosts the project may run a distro's Git that trusts it.
  if (isLocalGitRuntimeRouterInstalled() || isWslUncPath(path)) {
    return undefined
  }
  const { stderr } = extractExecError(error)
  const fatal = /^fatal: /m.exec(stderr)
  const message = fatal ? stderr.slice(fatal.index + fatal[0].length).trimEnd() : ''
  // Current "dubious ownership" and 2022 "unsafe repository" refusals both end with this command.
  return message.includes('git config --global --add safe.directory') ? `Git ${message}` : undefined
}

function* inspectGitRepoForRegistrationCommands(
  path: string
): GitRepoCommands<GitRepoRegistrationInfo> {
  if (!(yield* gitRepoIsDirectory(path))) {
    return { isRepo: false, rootPath: path, mainRepoPath: null }
  }
  const probe = yield* probeGitRepo(path)
  const isRepo = yield* isGitRepoFromProbe(path, probe)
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
          const mainCheckout = yield* mainRepoPathFromProbe(path, {
            result: 'repo',
            insideWorkTree: true,
            ...location
          })
          mainRepoPath = mainCheckout ? yield* getGitRepoRootCommands(mainCheckout) : null
        } else {
          rootPath = yield* rootPathFromMarker(path)
        }
      } else {
        rootPath = yield* rootPathFromMarker(path)
      }
    } catch {
      rootPath = yield* rootPathFromMarker(path)
    }
  } else if (isRepo) {
    rootPath = yield* rootPathFromMarker(path)
  }
  return { isRepo, ownershipError: probe.ownershipError, rootPath, mainRepoPath }
}

function* getGitRepoRootCommands(path: string): GitRepoCommands<string> {
  try {
    if (!(yield* gitRepoIsDirectory(path))) {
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
  return yield* rootPathFromMarker(path)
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

function* rootPathFromMarker(path: string): GitRepoCommands<string> {
  const markerScan = yield* gitRepoScanMarker(path)
  if (markerScan.status === 'valid') {
    return normalizeGitRepoRootForInputPath(path, markerScan.rootPath)
  }
  return path
}

function* canonicalizeGitDirPath(path: string): GitRepoCommands<string> {
  return (yield* gitRepoResolveRealPath(path)) ?? path
}

/** Return the main-checkout path only when `path` is a linked worktree. */
function* getLinkedWorktreeMainRepoRootCommands(path: string): GitRepoCommands<string | null> {
  try {
    if (!(yield* gitRepoIsDirectory(path))) {
      return null
    }
    const mainRepoPath = yield* mainRepoPathFromProbe(path, yield* probeGitRepo(path, true))
    return mainRepoPath ? yield* getGitRepoRootCommands(mainRepoPath) : null
  } catch {
    return null
  }
}

function* mainRepoPathFromProbe(path: string, probe: GitRepoProbe): GitRepoCommands<string | null> {
  if (!probe.insideWorkTree || !probe.gitDir || !probe.commonDir) {
    return null
  }
  const absoluteCommonDir = yield* canonicalizeGitDirPath(resolve(path, probe.commonDir))
  if (
    (yield* canonicalizeGitDirPath(resolve(path, probe.gitDir))) === absoluteCommonDir ||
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

function runGitRepoCommandsSync<T>(commands: GitRepoCommands<T>): T {
  let step = commands.next()
  while (!step.done) {
    const command = step.value
    try {
      if (command.kind === 'git') {
        step = commands.next(gitExecFileSync(command.args, { cwd: command.cwd, hostGit: true }))
      } else if (command.kind === 'isDirectory') {
        let isDir = false
        try {
          isDir = statSync(command.path, { throwIfNoEntry: false })?.isDirectory() ?? false
        } catch {
          isDir = false
        }
        step = commands.next(isDir)
      } else if (command.kind === 'scanGitMarker') {
        step = commands.next(scanGitMarkerSync(command.path))
      } else {
        step = commands.next(resolveRealPathSync(command.path))
      }
    } catch (error) {
      step = commands.throw(error)
    }
  }
  return step.value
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
