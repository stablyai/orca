import { existsSync, statSync } from 'node:fs'
import { basename, dirname, parse, resolve } from 'node:path'
import { normalizeRuntimePathSeparators } from '../../../../shared/file-access/cross-platform-path'
import {
  isWslUncPath,
  parseWslUncPath,
  toWindowsWslPath
} from '../../../../shared/file-access/wsl-paths'
import { scanGitMarkerSync } from './repo-git-marker-scan'
import { resolveRealPathSync } from '../../../../shared/file-access/real-path-sync'
import { extractExecError } from '../../command-runner/process-capture/exec-error'
import { localGitRuntimeDistro } from '../../command-runner/host-routing/local-git-runtime-route'
import {
  gitRepoOutput,
  readGitPathOutput,
  readGitWorktreeRootCommands,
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
  /** Why Git failed, for the marker-fallback warning. */
  gitError?: string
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

function isGitRepoFromProbe(
  path: string,
  { result, ownershipError, gitError }: GitRepoProbe
): boolean {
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
      path,
      gitError
    })
  }
  return markerScan.status === 'valid'
}

/** Only a clean pair of negative Git answers is a definitive non-repo. */
export function* probeGitRepo(
  path: string,
  includeLocation = false
): GitRepoCommands<GitRepoProbe> {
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
    return {
      result: 'indeterminate',
      ownershipError: readGitOwnershipError(path, error),
      gitError: extractExecError(error).stderr
    }
  }
}

function readGitOwnershipError(path: string, error: unknown): string | undefined {
  // Why: detection runs host Git, but a folder whose Git runs in WSL may be trusted by that distro.
  if (isWslUncPath(path) || localGitRuntimeDistro(path)) {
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
          // Why: an untracked folder only sits inside the ancestor repo (often $HOME); never swap it in.
          if (!(yield* isRepoRootOrTrackedFolder(path))) {
            return { isRepo: false, rootPath: path, mainRepoPath: null }
          }
          rootPath = normalizeGitRepoRootForInputPath(path, location.toplevel)
          const mainCheckout = mainRepoPathFromProbe(path, {
            result: 'repo',
            insideWorkTree: true,
            ...location
          })
          mainRepoPath = mainCheckout
            ? yield* getGitRepoRootCommands(mainCheckout, { outsideWorkTree: true })
            : null
        } else {
          rootPath = rootPathFromMarker(path)
        }
      } else {
        rootPath = rootPathFromMarker(path)
      }
    } catch (error) {
      console.warn('[isGitRepo] git could not resolve the repo root; using .git marker root', {
        path,
        error: extractExecError(error).stderr
      })
      rootPath = rootPathFromMarker(path)
    }
  } else if (isRepo) {
    rootPath = rootPathFromMarker(path)
  }
  return { isRepo, ownershipError: probe.ownershipError, rootPath, mainRepoPath }
}

/** A tracked subfolder is a monorepo package (#32868); an untracked one is not part of the repo. */
export function* isRepoRootOrTrackedFolder(path: string): GitRepoCommands<boolean> {
  // Git reports the prefix from its physical cwd, so symlink aliases need no comparison.
  if (!readGitPathOutput(yield* gitRepoOutput(['rev-parse', '--show-prefix'], { cwd: path }))) {
    return true
  }
  try {
    yield* gitRepoOutput(['rev-parse', '--verify', '--quiet', 'HEAD:./'], { cwd: path })
    return true
  } catch {
    return false
  }
}

function* getGitRepoRootCommands(
  path: string,
  options?: { outsideWorkTree?: boolean }
): GitRepoCommands<string> {
  try {
    if (!existsSync(path) || !statSync(path).isDirectory()) {
      return path
    }
    const root = yield* readGitWorktreeRootCommands(path, options)
    if (root) {
      return normalizeGitRepoRootForInputPath(path, root)
    }
  } catch {}
  return rootPathFromMarker(path)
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
  let root = markerScan.status === 'valid' ? markerScan.rootPath : path
  // Why: Git reports long names, so an 8.3 root (C:\Users\RUNNER~1) never matches later long-form paths.
  if (process.platform === 'win32' && root.includes('~') && !isWslUncPath(root)) {
    const longRoot = canonicalizeGitDirPath(root)
    // realpath also unwraps subst and mapped drives; keep the drive the user picked.
    root = pathRoot(longRoot) === pathRoot(root) ? longRoot : root
  }
  return markerScan.status === 'valid' ? normalizeGitRepoRootForInputPath(path, root) : root
}

function pathRoot(path: string): string {
  return parse(normalizeRuntimePathSeparators(path)).root.toLowerCase()
}

function canonicalizeGitDirPath(path: string): string {
  return resolveRealPathSync(path) ?? path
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

export function inspectGitRepoAccessAsync(path: string): Promise<GitRepoAccess> {
  return runGitRepoCommands(inspectGitRepoAccessCommands(path))
}

export function inspectGitRepoForRegistrationAsync(path: string): Promise<GitRepoRegistrationInfo> {
  return runGitRepoCommands(inspectGitRepoForRegistrationCommands(path))
}

export function getGitRepoRootAsync(path: string): Promise<string> {
  return runGitRepoCommands(getGitRepoRootCommands(path))
}
