import { GIT_MERGE_PREVIEW_TIMEOUT_MS } from '../../../../shared/git/commands/git-command-timeout'
import type { PRConflictSummary } from '../../../../shared/github/pull-requests/pull-request-types'
import {
  isUnsupportedMergeTreeMergeBaseError,
  isUnsupportedMergeTreeWriteTreeError
} from '../../../../shared/git/branches/git-merge-tree-capability'
import type { GitHubRepositoryIdentity } from '../../../../shared/github/repositories/repository-identity'
import { findGitHubRemoteNameForRepository } from '../../repositories/github-api-repository-remote-probe'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../../git/command-runner/git-environment/git-process-env'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../../../git/command-runner/git-runtime-options'
import { createLocalGitObjectQuarantine } from '../../../git/objects/local-git-object-quarantine'
import { exitedWithStatus } from '../../../../shared/git/objects/git-object-quarantine'
import { RuntimeRemoteFetchController } from '../../../runtime/repositories/runtime-remote-fetch-controller'
import { withLocalGitCapabilityCacheForExecution } from '../../../git/command-runner/host-routing/git-capability-state'
import {
  buildConflictSummaryCacheKey,
  dedupeBaseOidResolve,
  cachedConflictSummary,
  getConflictSummaryGitRuntimeKey,
  readFreshBaseTipResolution,
  rememberUnresolvedBaseTip,
  storeResolvedBaseTip
} from './conflict-summary-cache'

type LocalGitExecOptions = Pick<GitRuntimeOptions, 'wslDistro' | 'admissionTier'>
type BaseRefreshController = Pick<
  RuntimeRemoteFetchController,
  'refreshRemoteTrackingBaseForPreview'
>

let remoteFetches: BaseRefreshController | null = null

export function setPRConflictSummaryRemoteFetches(controller: BaseRefreshController): void {
  remoteFetches = controller
}

// Why offline: a background preview must not lazy-fetch a partial clone's missing objects.
function backgroundReadOptions(repoPath: string, localGitOptions: LocalGitExecOptions) {
  return { ...gitOptionsForWorktree(repoPath, localGitOptions), env: offlineGitEnv() }
}

export async function getPRConflictSummary(
  repoPath: string,
  baseRefName: string,
  baseRefOid: string,
  headRefOid: string,
  localGitOptions: LocalGitExecOptions = {},
  baseRepository: GitHubRepositoryIdentity | null = null
): Promise<PRConflictSummary | undefined> {
  // From a fork, origin is the contributor's copy and its base branch can be far behind.
  const remoteName =
    (baseRepository &&
      (await findGitHubRemoteNameForRepository(repoPath, baseRepository, localGitOptions))) ||
    'origin'
  // Use GitHub's head OID when no local branch exists, and refresh the live base to match current mergeability.
  const latestBaseOid = await resolveLatestBaseOidThrottled(
    repoPath,
    remoteName,
    baseRefName,
    baseRefOid,
    localGitOptions
  )
  // Immutable commit pairs let cache hits skip the entire Git derivation.
  const runtimeKey = getConflictSummaryGitRuntimeKey(localGitOptions.wslDistro)
  const summaryKey = buildConflictSummaryCacheKey(
    runtimeKey,
    repoPath,
    remoteName,
    baseRefName,
    headRefOid,
    latestBaseOid
  )
  return cachedConflictSummary(
    summaryKey,
    localGitOptions.admissionTier === 'background',
    async () => {
      const mergeBase = await resolveMergeBase(repoPath, headRefOid, latestBaseOid, localGitOptions)
      const [commitsBehind, files] = await Promise.all([
        countCommits(repoPath, `${headRefOid}..${latestBaseOid}`, localGitOptions),
        loadConflictingFiles(repoPath, mergeBase, headRefOid, latestBaseOid, localGitOptions)
      ])

      return {
        baseRef: baseRefName,
        ...(remoteName === 'origin' ? {} : { baseRemote: remoteName }),
        baseCommit: latestBaseOid.slice(0, 7),
        commitsBehind,
        files,
        ...(files.length === 0 ? { localMergeState: 'clean' as const } : {})
      }
    }
  )
}

async function resolveLatestBaseOidThrottled(
  repoPath: string,
  remoteName: string,
  baseRefName: string,
  fallbackBaseOid: string,
  localGitOptions: LocalGitExecOptions
): Promise<string> {
  const runtimeKey = getConflictSummaryGitRuntimeKey(localGitOptions.wslDistro)
  const baseKey = buildConflictSummaryCacheKey(runtimeKey, repoPath, remoteName, baseRefName)
  const cachedResolution = readFreshBaseTipResolution(baseKey)
  if (cachedResolution) {
    return cachedResolution.kind === 'resolved' ? cachedResolution.oid : fallbackBaseOid
  }
  return dedupeBaseOidResolve(baseKey, async () => {
    // Another caller can resolve the base between the first cache read and this factory.
    const freshResolution = readFreshBaseTipResolution(baseKey)
    if (freshResolution) {
      return freshResolution
    }
    const oid = await resolveLatestBaseOid(repoPath, remoteName, baseRefName, localGitOptions)
    if (oid) {
      storeResolvedBaseTip(baseKey, oid)
      return { kind: 'resolved', oid }
    }
    // Cache unresolved branch-wide probes, not each PR's distinct fallback base OID.
    rememberUnresolvedBaseTip(baseKey)
    return { kind: 'fallback-unresolved' }
  }).then((resolution) => (resolution.kind === 'resolved' ? resolution.oid : fallbackBaseOid))
}

async function resolveLatestBaseOid(
  repoPath: string,
  remoteName: string,
  baseRefName: string,
  localGitOptions: LocalGitExecOptions
): Promise<string | null> {
  const trackingRef = `refs/remotes/${remoteName}/${baseRefName}`
  remoteFetches ??= new RuntimeRemoteFetchController()
  // Keep cards available offline: failed refreshes fall back to local refs, then GitHub's base OID.
  await remoteFetches.refreshRemoteTrackingBaseForPreview(
    repoPath,
    {
      remote: remoteName,
      branch: baseRefName,
      ref: trackingRef,
      base: `${remoteName}/${baseRefName}`
    },
    localGitOptions
  )

  for (const ref of [trackingRef, `${remoteName}/${baseRefName}`]) {
    try {
      const { stdout } = await gitExecFileAsync(['rev-parse', '--verify', ref], {
        ...backgroundReadOptions(repoPath, localGitOptions)
      })
      const oid = stdout.trim()
      if (oid) {
        return oid
      }
    } catch {
      // Continue through ref forms before falling back to GitHub's base OID.
    }
  }

  return null
}

async function resolveMergeBase(
  repoPath: string,
  headOid: string,
  baseOid: string,
  localGitOptions: LocalGitExecOptions
): Promise<string> {
  const { stdout } = await gitExecFileAsync(['merge-base', headOid, baseOid], {
    ...backgroundReadOptions(repoPath, localGitOptions)
  })
  return stdout.trim()
}

async function countCommits(
  repoPath: string,
  range: string,
  localGitOptions: LocalGitExecOptions
): Promise<number> {
  const { stdout } = await gitExecFileAsync(['rev-list', '--count', range], {
    ...backgroundReadOptions(repoPath, localGitOptions)
  })
  return Number.parseInt(stdout.trim(), 10) || 0
}

async function loadConflictingFiles(
  repoPath: string,
  mergeBase: string,
  headOid: string,
  baseOid: string,
  localGitOptions: LocalGitExecOptions
): Promise<string[]> {
  const modernArgs = [
    'merge-tree',
    '--write-tree',
    '--name-only',
    '-z',
    '--no-messages',
    '--merge-base',
    mergeBase,
    headOid,
    baseOid
  ]
  const legacyArgs = [
    'merge-tree',
    '--write-tree',
    '--name-only',
    '-z',
    '--no-messages',
    headOid,
    baseOid
  ]
  // Quarantine the unused merged tree so preview reads cannot accumulate loose objects.
  const quarantine = createLocalGitObjectQuarantine(repoPath, localGitOptions)

  return withLocalGitCapabilityCacheForExecution(
    { cwd: repoPath, wslDistro: localGitOptions.wslDistro },
    (capabilities) => {
      const runMergeTree = (args: string[]): Promise<{ stdout: string }> => {
        const run = (
          env?: NodeJS.ProcessEnv,
          observeChildTermination?: (terminated: Promise<void>) => void
        ) =>
          gitExecFileAsync(args, {
            ...backgroundReadOptions(repoPath, localGitOptions),
            ...(localGitOptions.admissionTier === 'background'
              ? { timeout: GIT_MERGE_PREVIEW_TIMEOUT_MS }
              : {}),
            ...(env ? { env } : {}),
            ...(observeChildTermination ? { observeChildTermination } : {})
          })
        // Probe support before creating a quarantine that older Git cannot prune.
        return capabilities.isKnownSupported('merge-tree-write-tree') ? quarantine.run(run) : run()
      }
      return capabilities.runWithFallback(
        'merge-tree-write-tree',
        () =>
          capabilities.runWithFallback(
            'merge-tree-merge-base',
            async () => {
              try {
                const result = await runMergeTree(modernArgs)
                return parseMergeTreeNameOnlyOutput(result.stdout)
              } catch (error) {
                if (isUnsupportedMergeTreeWriteTreeError(error)) {
                  throw error
                }
                // Conflicts exit 1 but still provide the file list; option rejection alone triggers fallback.
                const conflictOutput = conflictListOutput(error)
                if (conflictOutput) {
                  return parseMergeTreeNameOnlyOutput(conflictOutput)
                }
                throw error
              }
            },
            () => loadConflictingFilesWithLegacyMergeTree(runMergeTree, legacyArgs),
            isUnsupportedMergeTreeMergeBaseError
          ),
        async () => {
          // Older Git cannot derive a reliable merge-conflict list; cache the unsupported capability.
          throw new Error('Git merge-tree --write-tree is unavailable on this execution host.')
        },
        isUnsupportedMergeTreeWriteTreeError
      )
    }
  )
}

async function loadConflictingFilesWithLegacyMergeTree(
  runMergeTree: (args: string[]) => Promise<{ stdout: string }>,
  legacyArgs: string[]
): Promise<string[]> {
  try {
    const result = await runMergeTree(legacyArgs)
    return parseMergeTreeNameOnlyOutput(result.stdout)
  } catch (fallbackError) {
    const fallbackOutput = conflictListOutput(fallbackError)
    if (fallbackOutput) {
      return parseMergeTreeNameOnlyOutput(fallbackOutput)
    }
    throw fallbackError
  }
}

/** Only a merge-tree that exited 1 printed a complete conflict list; a killed, failed or
 * overflowed run can leave partial stdout that must not read as a clean or partial list. */
function conflictListOutput(error: unknown): string {
  if (!exitedWithStatus(error) || typeof error !== 'object' || error === null) {
    return ''
  }
  if (!('code' in error) || error.code !== 1 || !('stdout' in error)) {
    return ''
  }
  return typeof error.stdout === 'string' ? error.stdout : ''
}

function parseMergeTreeNameOnlyOutput(stdout: string): string[] {
  const entries = stdout.split('\0').filter(Boolean)
  if (entries.length === 0) {
    return []
  }

  const [, ...files] = entries
  return files
}
