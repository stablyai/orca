import { lstat, readFile } from 'node:fs/promises'
import { join, posix, relative, sep, win32 } from 'node:path'
import {
  realpathAcrossWslDriveMount,
  windowsFsPath
} from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { isDescendantOrEqualAsync } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { joinWslUncGitPath, parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { translateWslOutputPath } from '../../command-runner/host-routing/wsl-path-translation'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'

/**
 * The canonical directory of the repo `repoSubpath` names inside `worktreePath` (a nested repo,
 * submodule or linked worktree), or null when the subpath is malformed, resolves through symlinks
 * outside the worktree, or is not a non-bare worktree root (a bare repo, a `.git` dir, a plain
 * subdirectory): their config is tracked content and could run commands. Run git in the returned
 * path, so a link retargeted after the check cannot redirect it. An absent or empty subpath is the
 * worktree itself, returned unchanged with no I/O. Typed `unknown` because IPC callers are unvalidated.
 */
export async function resolveNestedRepoPath(
  worktreePath: string,
  repoSubpath: unknown,
  options: GitRuntimeOptions = {}
): Promise<string | null> {
  if (repoSubpath === undefined || repoSubpath === '') {
    return worktreePath
  }
  const wslRoot = isWslRoot(worktreePath)
  if (typeof repoSubpath !== 'string' || !isWellFormedRepoSubpath(repoSubpath, wslRoot)) {
    return null
  }
  try {
    // WSL UNC paths spell Linux-only name characters (`:`, `?`) as U+F000 stand-ins.
    const repoPath = wslRoot
      ? (joinWslUncGitPath(worktreePath, repoSubpath) ?? worktreePath)
      : join(worktreePath, ...repoSubpath.split('/'))
    const [realRepo, realRoot] = await Promise.all([
      realpathAcrossWslDriveMount(repoPath),
      realpathAcrossWslDriveMount(worktreePath)
    ])
    if ((await containedRelativePath(realRoot, realRepo)) === null) {
      return null
    }
    return (await isNonBareWorktreeRoot(realRepo, options)) ? realRepo : null
  } catch {
    return null
  }
}

/**
 * Leading args of a `rev-parse` that refuses implicitly discovered bare repos (Git 2.38+), whose
 * config is tracked content that could run commands. Read its answer with `readNonBareProbe`.
 */
export const NON_BARE_PROBE_ARGS = [
  '-c',
  'safe.bareRepository=explicit',
  'rev-parse',
  '--is-inside-work-tree',
  '--is-bare-repository'
]

/**
 * The output after the probe's two flag lines, less the final record terminator they use, or null
 * unless they say a non-bare worktree. CR and LF elsewhere stay: both are legal in POSIX paths.
 */
export function readNonBareProbe(stdout: string): string | null {
  const insideEnd = stdout.indexOf('\n')
  const bareEnd = stdout.indexOf('\n', insideEnd + 1)
  if (insideEnd === -1 || bareEnd === -1) {
    return null
  }
  const eol = stdout[insideEnd - 1] === '\r' ? '\r\n' : '\n'
  const insideWorkTree = stdout.slice(0, insideEnd + 1 - eol.length)
  const bare = stdout.slice(insideEnd + 1, bareEnd + 1 - eol.length)
  if (insideWorkTree !== 'true' || bare !== 'false') {
    return null
  }
  const rest = stdout.slice(bareEnd + 1)
  return rest.endsWith(eol) ? rest.slice(0, -eol.length) : rest
}

/** Options with the WSL distro Git will run under, so its Linux output paths map back. */
export function routedGitReadOptions(
  cwd: string,
  options: GitRuntimeOptions
): ReturnType<typeof gitReadOptionsForWorktree> {
  return routeLocalGitOptions(gitReadOptionsForWorktree(cwd, options))
}

/** A path Git printed (absolute, or relative to `cwd`), as one Node can open. */
export function hostGitPath(path: string, cwd: string, routed: { wslDistro?: string }): string {
  const isAbs =
    process.platform === 'win32'
      ? path.startsWith('/') || /^([a-zA-Z]:)?[\\/]/.test(path)
      : path.startsWith('/')
  if (isAbs) {
    return translateWslOutputPath(path, cwd, routed)
  }
  // Like the absolute branch, Linux-only name characters (`module:name`) need their UNC stand-ins.
  const wslJoined = isWslRoot(cwd) ? joinWslUncGitPath(cwd, path) : null
  return wslJoined ? win32.normalize(wslJoined) : join(cwd, path)
}

/**
 * The gitdir `dir`'s own `.git` entry names: the directory itself, or a gitdir file's target.
 * Null when the entry is missing, a symlink, or not a gitdir file. Git refuses to track `.git`,
 * so requiring one blocks a tracked bare repo on every Git version, even one faking `core.worktree`.
 */
export async function readGitEntryDir(
  dir: string,
  options: GitRuntimeOptions
): Promise<string | null> {
  const gitPath = join(dir, '.git')
  try {
    const entry = await lstat(windowsFsPath(gitPath))
    if (entry.isDirectory()) {
      return gitPath
    }
    if (!entry.isFile()) {
      return null
    }
    const content = await readFile(windowsFsPath(gitPath), 'utf8')
    if (!content.startsWith('gitdir: ')) {
      return null
    }
    const lineEnd = content.indexOf('\n')
    const rawLine = lineEnd === -1 ? content.slice(8) : content.slice(8, lineEnd)
    // Git's read_gitfile_gently strips only terminal CR/LF, preserving significant trailing spaces.
    const target = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    return target ? hostGitPath(target, dir, routedGitReadOptions(dir, options)) : null
  } catch {
    return null
  }
}

/** Whether `dir` (a realpath) is the root of a non-bare worktree, per its `.git` entry and Git. */
async function isNonBareWorktreeRoot(dir: string, options: GitRuntimeOptions): Promise<boolean> {
  if (!(await readGitEntryDir(dir, options))) {
    return false
  }
  const routed = routedGitReadOptions(dir, options)
  const { stdout } = await gitExecFileAsync([...NON_BARE_PROBE_ARGS, '--show-toplevel'], routed)
  const toplevel = readNonBareProbe(stdout)
  if (!toplevel) {
    return false
  }
  const realToplevel = await realpathAcrossWslDriveMount(hostGitPath(toplevel, dir, routed))
  return (await containedRelativePath(dir, realToplevel)) === ''
}

/** Whether `worktreePath` is a WSL UNC root, whose names follow Linux rules, not Windows ones. */
export function isWslRoot(worktreePath: string): boolean {
  return process.platform === 'win32' && parseWslUncPath(worktreePath) !== null
}

/**
 * Whether `repoSubpath` is a '/'-separated relative path (as git prints) of plain segments. On a
 * native Windows root, `\` and `:` are separator, drive or stream syntax and are refused; on POSIX
 * and WSL roots they are legal name characters.
 */
export function isWellFormedRepoSubpath(repoSubpath: string, wslRoot = false): boolean {
  if (repoSubpath.includes('\0') || repoSubpath.startsWith('/')) {
    return false
  }
  if (process.platform === 'win32' && !wslRoot && /[\\:]/.test(repoSubpath)) {
    return false
  }
  return repoSubpath.split('/').every((s) => s !== '' && s !== '.' && s !== '..')
}

/**
 * `target` relative to `root` ('/'-separated, '' when equal), or null when it lies outside. Both
 * must already be realpaths. WSL UNC paths compare their Linux tail case-sensitively, unlike the
 * case-folding Windows containment check.
 */
export async function containedRelativePath(root: string, target: string): Promise<string | null> {
  const rootWsl = process.platform === 'win32' ? parseWslUncPath(root) : null
  const targetWsl = process.platform === 'win32' ? parseWslUncPath(target) : null
  if (rootWsl || targetWsl) {
    if (!rootWsl || !targetWsl || rootWsl.distro.toLowerCase() !== targetWsl.distro.toLowerCase()) {
      return null
    }
    const rel = posix.relative(rootWsl.linuxPath, targetWsl.linuxPath)
    return rel === '..' || rel.startsWith('../') || posix.isAbsolute(rel) ? null : rel
  }
  if (!(await isDescendantOrEqualAsync(target, root))) {
    return null
  }
  const rel = relative(root, target).split(sep).join('/')
  // A Unicode-equivalent spelling can pass containment yet not relativize cleanly.
  return rel === '..' || rel.startsWith('../') || posix.isAbsolute(rel) ? null : rel
}
