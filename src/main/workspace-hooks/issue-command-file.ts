// .orca/issue-command and .orca/review-command are local; orca.yaml supplies the tracked project default.
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { replaceLocalFileBytesIfUnchanged } from '../filesystem/local-file-io/local-disk-bytes-replace'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import {
  resolveContainedGitignoreWritePath,
  resolveContainedIssueCommandClearPath,
  resolveContainedIssueCommandReadPath,
  resolveContainedIssueCommandWritePath
} from './issue-command-containment'
import { loadHooksAsync } from './hooks'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../git/command-runner/git-runtime-options'
import { checkIgnoredPaths } from '../git/source-control/ignores/check-ignored-paths'
import {
  REPO_COMMAND_YAML_KEY,
  type RepoCommandKind
} from '#shared/workspace-setup/repo-command-kind'
import {
  guardWslUncPathAccess,
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../wsl/filesystem/wsl-unc-access-gate'

type IssueCommandGitOptions = GitRuntimeOptions | (() => GitRuntimeOptions)

const ORCA_DIR = '.orca'
const pendingWrites = new Map<string, Promise<void>>()

export function getRepoCommandRelativePath(kind: RepoCommandKind): string {
  return `${ORCA_DIR}/${kind}-command`
}

export function getIssueCommandFilePath(repoPath: string, kind: RepoCommandKind = 'issue'): string {
  return join(repoPath, getRepoCommandRelativePath(kind))
}

type ResolvedIssueCommand = {
  localContent: string | null
  sharedContent: string | null
  effectiveContent: string | null
  localFilePath: string
  source: 'local' | 'shared' | 'none'
  /** Set only once Git confirms the local file is not committed; a committed file came from the repo. */
  localUntracked?: true
}

async function isContainedWithinRepo(repoPath: string, targetPath: string): Promise<boolean> {
  try {
    const [canonicalRepo, canonicalTarget] = await Promise.all([
      realpath(repoPath),
      realpath(targetPath)
    ])
    const rel = relative(canonicalRepo, canonicalTarget)
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  } catch {
    return false
  }
}

async function hasIssueCommandSymlink(repoPath: string, kind: RepoCommandKind): Promise<boolean> {
  try {
    const [dirStat, fileStat] = await Promise.all([
      lstat(join(repoPath, ORCA_DIR)),
      lstat(getIssueCommandFilePath(repoPath, kind))
    ])
    return dirStat.isSymbolicLink() || fileStat.isSymbolicLink()
  } catch {
    return true
  }
}

/** A submodule or nested repo at .orca commits the file in an index the outer ls-files never lists. */
async function isOrcaDirNestedRepo(repoPath: string): Promise<boolean> {
  try {
    await lstat(join(repoPath, ORCA_DIR, '.git'))
    return true
  } catch (error) {
    return !isFileMissing(error)
  }
}

async function readIssueCommandAsync(
  repoPath: string,
  kind: RepoCommandKind
): Promise<ResolvedIssueCommand> {
  const filePath = getIssueCommandFilePath(repoPath, kind)
  const [localContent, sharedHooks] = await Promise.all([
    resolveContainedIssueCommandReadPath(repoPath, kind).then((safePath) =>
      safePath
        ? readFile(safePath, 'utf-8').then(
            (content) => content.trim() || null,
            () => null
          )
        : null
    ),
    loadHooksAsync(repoPath)
  ])
  const sharedContent = sharedHooks?.[REPO_COMMAND_YAML_KEY[kind]]?.trim() || null
  const effectiveContent = localContent ?? sharedContent

  return {
    localContent,
    sharedContent,
    effectiveContent,
    localFilePath: filePath,
    source: localContent ? 'local' : sharedContent ? 'shared' : 'none'
  }
}

/**
 * Reads the issue command but never starts a stopped WSL distro for a background read: its
 * `\\wsl.localhost` touch is refused with the unreachable result. `wakeWslDistro` is a launch, a
 * user act that may start it.
 */
export async function readIssueCommandUnlessWslStopped(
  repoPath: string,
  options: { wakeWslDistro?: boolean; gitOptions?: IssueCommandGitOptions } = {},
  kind: RepoCommandKind = 'issue'
): Promise<ResolvedIssueCommand & { status?: 'error'; refusedWslDistro?: string }> {
  try {
    return await guardWslUncPathAccess(
      repoPath,
      async () => {
        const result = await readIssueCommandAsync(repoPath, kind)
        // Only launches gate on trust, so Settings renders skip the Git spawn.
        if (
          result.source === 'local' &&
          options.wakeWslDistro &&
          (await isIssueCommandUntracked(repoPath, options.gitOptions, kind))
        ) {
          return { ...result, localUntracked: true as const }
        }
        return result
      },
      { wake: options.wakeWslDistro === true }
    )
  } catch (error) {
    if (error instanceof WslDistroStoppedError || error instanceof WslDistroUnverifiableError) {
      return {
        status: 'error',
        localContent: null,
        sharedContent: null,
        effectiveContent: null,
        localFilePath: getIssueCommandFilePath(repoPath, kind),
        source: 'none',
        // Names the distro so the editor can stay read-only and re-read once it runs.
        refusedWslDistro: error.distro
      }
    }
    throw error
  }
}

/**
 * `writeIssueCommand` that refuses a stopped WSL distro's repo unless the user is saving their own
 * edit (`wakeWslDistro`): a write the user never made must not start it or replace a hidden file.
 */
export async function writeIssueCommandUnlessWslStopped(
  repoPath: string,
  content: string,
  gitOptions: IssueCommandGitOptions,
  options: { wakeWslDistro?: boolean } = {},
  kind: RepoCommandKind = 'issue'
): Promise<void> {
  // The last save sent must land last; the guard is inside because distro starts can resume out of order.
  await runKeyedSerializedOperation(pendingWrites, getIssueCommandFilePath(repoPath, kind), () =>
    guardWslUncPathAccess(repoPath, () => writeIssueCommand(repoPath, content, gitOptions, kind), {
      wake: options.wakeWslDistro === true,
      // A host-path repo whose Git runs in WSL starts the distro through the ignore check a save
      // runs; clearing runs no Git, so it leaves the options unresolved.
      wslDistro: content.trim() ? gitWslDistro(gitOptions) : undefined
    })
  )
}

function gitWslDistro(gitOptions: IssueCommandGitOptions): string | undefined {
  try {
    return (typeof gitOptions === 'function' ? gitOptions() : gitOptions).wslDistro
  } catch {
    // A runtime awaiting repair resolves no Git distro; the path still gates UNC repos.
    return undefined
  }
}

/** Empty content removes the local override so the shared orca.yaml command applies. */
export async function writeIssueCommand(
  repoPath: string,
  content: string,
  options: IssueCommandGitOptions = {},
  kind: RepoCommandKind = 'issue'
): Promise<void> {
  const trimmed = content.trim()

  try {
    if (!trimmed) {
      const clearPath = await resolveContainedIssueCommandClearPath(repoPath, kind)
      if (clearPath) {
        await rm(clearPath, { force: true })
      }
      return
    }

    const writePath = await resolveContainedIssueCommandWritePath(repoPath, kind)
    if (!(await isIssueCommandIgnoredByGit(repoPath, options, kind))) {
      await ensureOrcaDirIgnored(repoPath)
    }
    // A partial in-place write would leave a truncated override; swap a complete temp file in instead.
    const written = await replaceLocalFileBytesIfUnchanged(
      writePath,
      (tempPath, options) => writeFile(tempPath, `${trimmed}\n`, options),
      {}
    )
    if (!written.ok) {
      throw new Error(`Could not replace the ${kind} command file`)
    }
  } catch (err) {
    console.error(`[hooks] Failed to write ${kind} command:`, err)
    throw err
  }
}

async function isIssueCommandUntracked(
  repoPath: string,
  options: IssueCommandGitOptions = {},
  kind: RepoCommandKind
): Promise<boolean> {
  const relativePath = getRepoCommandRelativePath(kind)
  const targetPath = getIssueCommandFilePath(repoPath, kind)
  // Never auto-trust a symlinked .orca dir or command file: a tracked symlink fools git ls-files.
  if (
    (await hasIssueCommandSymlink(repoPath, kind)) ||
    (await isOrcaDirNestedRepo(repoPath)) ||
    !(await isContainedWithinRepo(repoPath, targetPath))
  ) {
    return false
  }
  // Verify exact ASCII filename on disk: APFS folds Unicode (e.g. ſ, ß, ẞ) to `issue-command` while git :(icase) only folds ASCII.
  try {
    const [canonicalRepo, canonicalTarget] = await Promise.all([
      realpath(repoPath),
      realpath(targetPath)
    ])
    const actualRel = relative(canonicalRepo, canonicalTarget).split(sep).join('/')
    if (actualRel !== relativePath) {
      return false
    }
    const entries = await readdir(dirname(canonicalTarget))
    if (!entries.includes(basename(relativePath))) {
      return false
    }
  } catch {
    return false
  }
  try {
    // icase: macOS/Windows check a committed `.Orca/issue-command` out as this very file.
    const { stdout } = await gitExecFileAsync(
      ['ls-files', '-z', '--', `:(icase,literal)${relativePath}`],
      gitOptionsForWorktree(repoPath, typeof options === 'function' ? options() : options)
    )
    return stdout.split('\0').every((trackedPath) => !trackedPath)
  } catch (error) {
    // Folder workspaces have no Git, so nothing can be committed; any other failure still asks.
    return error instanceof Error && /not a git repository/i.test(error.message)
  }
}

/** Consult Git before changing shared ignore rules for a private override. */
async function isIssueCommandIgnoredByGit(
  repoPath: string,
  options: IssueCommandGitOptions = {},
  kind: RepoCommandKind
): Promise<boolean> {
  try {
    const issueCommandPath = getRepoCommandRelativePath(kind)
    const ignored = await checkIgnoredPaths(
      repoPath,
      [issueCommandPath],
      // Runtime repair must not block saving or clearing the local override.
      typeof options === 'function' ? options() : options
    )
    return ignored.includes(issueCommandPath)
  } catch {
    // Preserve the existing ignore-file fallback if Git cannot inspect the rules.
    return false
  }
}

async function ensureOrcaDirIgnored(repoPath: string): Promise<void> {
  try {
    const gitignorePath = await resolveContainedGitignoreWritePath(repoPath)
    if (!gitignorePath) {
      console.warn('[hooks] Skipping .gitignore update because .gitignore links outside repository')
      return
    }
    const current = await readFile(gitignorePath).catch(() => Buffer.alloc(0))
    const content = current.toString('utf8')
    if (/^\.orca\/?$/m.test(content)) {
      return
    }
    const separator = current.length > 0 && !content.endsWith('\n') ? '\n' : ''
    // Git patterns can contain non-UTF-8 bytes. Encode only the new rule.
    const updated = Buffer.concat([current, Buffer.from(`${separator}.orca\n`)])
    // A partial in-place write would truncate the repo's .gitignore; swap a complete temp file in instead.
    const written = await replaceLocalFileBytesIfUnchanged(
      gitignorePath,
      (tempPath, createOptions) => writeFile(tempPath, updated, createOptions),
      {
        expectedSha256: createHash('sha256').update(current).digest('hex'),
        allowMissing: true
      }
    )
    if (!written.ok) {
      throw new Error('.gitignore changed while adding the .orca rule')
    }
  } catch {
    console.warn('[hooks] Could not update .gitignore to exclude .orca')
  }
}
