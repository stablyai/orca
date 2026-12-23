import { createHash } from 'node:crypto'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { GitExecOptions } from '../../git/command-runner/git-exec-options'
import { isMaxBufferOverflowError } from '../../git/command-runner/process-capture/max-buffer-overflow'
import { canQueryRemoteBranchName } from '../../git/refs/resolution/branch-conflict-ref-probes'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import { readEffectiveLocalGitConfigSignature } from '../../git/remotes/effective-git-config-signature'
import { probeLocalExactCommitRef } from '../../git/worktrees/creation/worktree-base-ref-probe'
import type { RemoteTrackingBase } from './runtime-remote-fetch-controller'

export type OriginBaseReport = { ref: string; oid: string; origin: string }

async function originIdentity(options: GitExecOptions): Promise<string | undefined> {
  // Porcelain reports destinations only. Require the standard mapping and bind it to the effective URL.
  // Branch-dependent includes can change without any config file changing.
  const { stdout } = await gitExecFileAsync(
    [
      'config',
      '--get-regexp',
      '^(includeif\\.[oO][nN][bB][rR][aA][nN][cC][hH]:.*\\.path|core\\.sshcommand|ssh\\.variant|remote\\.origin\\.fetch|submodule\\..*\\.url)$'
    ],
    options
  )
  if (stdout.trim() !== 'remote.origin.fetch +refs/heads/*:refs/remotes/origin/*') {
    return undefined
  }
  const url = await gitExecFileAsync(['remote', 'get-url', 'origin'], options)
  return url.stdout.trim()
    ? createHash('sha256').update(options.cwd).update('\0').update(url.stdout).digest('hex')
    : undefined
}

function configSignature(options: GitExecOptions): Promise<string | undefined> {
  // Compare the same fields even when a recent config ages past Git's racy-write window during fetch.
  return readEffectiveLocalGitConfigSignature(
    {
      repoPath: options.cwd,
      connectionId: null,
      wslDistro: options.wslDistro
    },
    'always'
  )
}

async function reportableOrigin(options: GitExecOptions) {
  const { stdout } = await gitExecFileAsync(['--version'], options)
  const version = /^git version (\d+)\.(\d+)/.exec(stdout)
  if (!version || Number(version[1]) < 2 || (version[1] === '2' && Number(version[2]) < 41)) {
    return undefined
  }
  // Porcelain suppresses recursive fetching, so preserve plain fetch for repositories with submodules.
  const modules = await gitExecFileAsync(['ls-files', '--', ':(top,literal).gitmodules'], options)
  if (modules.stdout) {
    return undefined
  }
  // Detect a temporary origin or refspec change even if it is restored before reuse.
  const signature = await configSignature(options)
  const origin = signature && (await originIdentity(options))
  return origin ? { signature, origin } : undefined
}

export async function fetchWithOriginBaseReport(
  remote: string,
  branch: string | undefined,
  options: GitExecOptions
): Promise<OriginBaseReport | undefined> {
  const before =
    remote === 'origin' &&
    branch &&
    branch !== 'HEAD' &&
    canQueryRemoteBranchName(branch) &&
    !branch.startsWith('refs/') &&
    !isFullGitObjectId(branch)
      ? await reportableOrigin(options).catch(() => undefined)
      : undefined
  if (before) {
    try {
      const { stdout } = await gitExecFileAsync(
        ['fetch', '--porcelain', '--verbose', remote],
        options
      )
      const ref = `refs/remotes/origin/${branch}`
      for (const line of stdout.split(/\r?\n/)) {
        // --verbose includes unchanged refs (=), fast-forwards, forced updates and new refs.
        const match = /^[ =+*] [0-9a-f]+ ([0-9a-f]+) (\S+)$/.exec(line)
        if (match?.[2] === ref && isFullGitObjectId(match[1])) {
          return (await configSignature(options)) === before.signature
            ? { ref, oid: match[1], origin: before.origin }
            : undefined
        }
      }
      return undefined
    } catch (error) {
      // A verbose listing can exceed the capture limit even when the normal fetch fits.
      if (!isMaxBufferOverflowError(error)) {
        throw error
      }
    }
  }
  await gitExecFileAsync(['fetch', remote], options)
  return undefined
}

export async function matchesOriginBaseReport(
  cwd: string,
  base: RemoteTrackingBase,
  report: OriginBaseReport,
  options: LocalGitExecOptions
): Promise<boolean> {
  if (
    base.remote !== 'origin' ||
    base.ref !== report.ref ||
    report.ref !== `refs/remotes/origin/${base.branch}`
  ) {
    return false
  }
  const gitOptions = { cwd, ...options }
  const before = await configSignature(gitOptions)
  if (!before || report.origin !== (await originIdentity(gitOptions).catch(() => undefined))) {
    return false
  }
  const probe = await probeLocalExactCommitRef(cwd, base.ref, options)
  return (
    probe.status === 'present' &&
    probe.oid === report.oid &&
    before === (await configSignature(gitOptions))
  )
}
