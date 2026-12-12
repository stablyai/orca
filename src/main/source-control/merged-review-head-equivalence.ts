import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../git/command-runner/git-exec-file'
import { gitOptionsForWorktree } from '../git/command-runner/git-runtime-options'
import { offlineGitEnv } from '../git/command-runner/git-environment/git-process-env'
import { createLocalGitObjectQuarantine } from '../git/objects/local-git-object-quarantine'
import { withLocalGitCapabilityCacheForExecution } from '../git/command-runner/host-routing/git-capability-state'
import {
  isUnsupportedMergeTreeMergeBaseError,
  isUnsupportedMergeTreeWriteTreeError
} from '../../shared/git/branches/git-merge-tree-capability'
import { MergedReviewMembershipMemo } from './merged-review-membership-memo'
import type { HostedReviewLocalGitOptions } from './hosted-review-git-options'

type Proof = 'equivalent' | 'unproven'

const BASE_REMOTES = ['origin', 'upstream']
const GIT_OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
// A fetch can make an unproven result provable without changing any commit IDs.
const proofMemo = new MergedReviewMembershipMemo<Proof>({
  weight: () => 1,
  maxWeight: 200,
  ttl: (proof) => (proof === 'equivalent' ? 6 * 60 * 60_000 : 0)
})

// Offline: a partial clone would otherwise lazy-fetch a missing review head and its whole history.
function proofGitOptions(repoPath: string, localGitOptions: HostedReviewLocalGitOptions) {
  return {
    ...gitOptionsForWorktree(repoPath, localGitOptions),
    env: offlineGitEnv(),
    timeout: 10_000
  }
}

/**
 * True when HEAD's tree is a remote base commit's tree plus exactly the merged review's changes (an
 * equivalent rebase). Only final trees are compared, not intermediate commits. Unprovable cases return false.
 */
export async function mergedReviewHeadIsEquivalent(args: {
  repoPath: string
  connectionId?: string | null
  localGitOptions: HostedReviewLocalGitOptions
  reviewHeadOid: string | undefined
  baseBranchName: string | undefined
  headOid: string
}): Promise<boolean> {
  const reviewHead = args.reviewHeadOid?.trim().toLowerCase() ?? ''
  const head = args.headOid.trim().toLowerCase()
  const baseBranch = args.baseBranchName?.trim() ?? ''
  // SSH repo paths live on the remote host, which runs its own lookup with local Git.
  if (
    args.connectionId ||
    !GIT_OBJECT_ID.test(reviewHead) ||
    !GIT_OBJECT_ID.test(head) ||
    reviewHead === head ||
    !baseBranch ||
    baseBranch.startsWith('-')
  ) {
    return false
  }
  try {
    const gitOptions = proofGitOptions(args.repoPath, args.localGitOptions)
    // Missing review objects may arrive on the next fetch; do not retain that inconclusive result.
    await gitExecFileAsync(['cat-file', '-e', `${reviewHead}^{commit}`], gitOptions)
    const baseTips: string[] = []
    for (const remote of BASE_REMOTES) {
      try {
        const { stdout } = await gitExecFileAsync(
          ['rev-parse', '--verify', `refs/remotes/${remote}/${baseBranch}^{commit}`],
          gitOptions
        )
        const tip = stdout.trim()
        if (GIT_OBJECT_ID.test(tip)) {
          baseTips.push(tip)
        }
      } catch {
        // Missing remote bases cannot establish equivalence.
      }
    }
    const key = JSON.stringify([
      args.localGitOptions.wslDistro ?? null,
      args.repoPath,
      baseTips,
      reviewHead,
      head
    ])
    const proof = await proofMemo.read(key, async () => {
      try {
        return await proveEquivalence(
          args.repoPath,
          args.localGitOptions,
          reviewHead,
          baseTips,
          head
        )
      } catch {
        return 'unproven'
      }
    })
    return proof === 'equivalent'
  } catch {
    return false
  }
}

// Plain false spellings only; anything else (2, a bare key, 00, a typo) counts as enabled.
const FALSE_CONFIG_VALUE = /^(?:false|no|off|0|)$/i

/**
 * merge-tree runs configured merge drivers (arbitrary commands that can read the working tree) and,
 * with merge.renormalize, clean filters; either could fake HEAD's tree. Unreadable config fails closed.
 */
async function mergeTreeRunsOnlyBuiltInMerges(
  gitOptions: ReturnType<typeof proofGitOptions>
): Promise<boolean> {
  try {
    const { stdout } = await gitExecFileAsync(['config', '--null', '--list'], gitOptions)
    return stdout.split('\0').every((entry) => {
      const newline = entry.indexOf('\n')
      const key = (newline === -1 ? entry : entry.slice(0, newline)).toLowerCase()
      const value = newline === -1 ? null : entry.slice(newline + 1)
      if (key === 'merge.renormalize') {
        return value !== null && FALSE_CONFIG_VALUE.test(value)
      }
      // Any driver entry, whatever its value, can name a command.
      if (key.startsWith('merge.') && key.endsWith('.driver')) {
        return false
      }
      return true
    })
  } catch {
    return false
  }
}

async function proveEquivalence(
  repoPath: string,
  localGitOptions: HostedReviewLocalGitOptions,
  reviewHead: string,
  baseTips: string[],
  head: string
): Promise<Proof> {
  const gitOptions = proofGitOptions(repoPath, localGitOptions)
  const read = async (argv: string[]) => (await gitExecFileAsync(argv, gitOptions)).stdout.trim()
  const headTree = await read(['rev-parse', '--verify', `${head}^{tree}`])
  let mergeTreeIsPure: Promise<boolean> | undefined
  for (const baseTip of baseTips) {
    let base: string
    try {
      base = await read(['merge-base', head, baseTip])
    } catch {
      continue
    }
    // A base with HEAD's tree means HEAD adds nothing itself, e.g. a reused branch name at main.
    if (!GIT_OBJECT_ID.test(base) || (await read(['rev-parse', `${base}^{tree}`])) === headTree) {
      continue
    }
    // A review rebuilt on a newer base (e.g. through the host's API) also carries that base's
    // commits; its own fork point from the base branch isolates just the review's changes.
    const reviewForkPoint = async (): Promise<string | null> => {
      const forkPoint = await read(['merge-base', reviewHead, baseTip]).catch(() => '')
      if (!GIT_OBJECT_ID.test(forkPoint) || forkPoint === reviewHead) {
        return null
      }
      // A fork point inside base is the merge base the first proof already used.
      const forkPointInBase = await gitExecFileAsync(
        ['merge-base', '--is-ancestor', forkPoint, base],
        gitOptions
      ).then(
        () => true,
        () => false
      )
      return forkPointInBase ? null : forkPoint
    }
    // Exact per-path mode/blob transitions only match when the bases never touched those paths.
    // A failed comparison only fails this attempt, never the other base tips.
    const reviewDeltaMatches = async (reviewBase: string): Promise<boolean> => {
      if (!GIT_OBJECT_ID.test(reviewBase)) {
        return false
      }
      const delta = async (from: string, to: string) =>
        (
          await gitExecFileAsyncBuffer(
            ['diff-tree', '-r', '-z', '--no-abbrev', '--no-renames', from, to],
            gitOptions
          )
        ).stdout
      try {
        const [reviewDelta, headDelta] = await Promise.all([
          delta(reviewBase, reviewHead),
          delta(base, head)
        ])
        return reviewDelta.length > 0 && reviewDelta.equals(headDelta)
      } catch {
        return false
      }
    }
    const deltaProof = async (): Promise<boolean> => {
      // No shared history with this base is an unproven attempt, not a failed proof.
      const reviewBase = await read(['merge-base', reviewHead, base]).catch(() => '')
      if (await reviewDeltaMatches(reviewBase)) {
        return true
      }
      const forkPoint = await reviewForkPoint()
      return forkPoint ? reviewDeltaMatches(forkPoint) : false
    }
    if (!(await (mergeTreeIsPure ??= mergeTreeRunsOnlyBuiltInMerges(gitOptions)))) {
      if (await deltaProof()) {
        return 'equivalent'
      }
      continue
    }
    const proven = await withLocalGitCapabilityCacheForExecution(
      { cwd: repoPath, wslDistro: localGitOptions.wslDistro },
      (capabilities) => {
        const mergedTreeMatches = async (mergeBase: string | null): Promise<boolean> => {
          const argv = ['merge-tree', '--write-tree']
          if (mergeBase) {
            argv.push('--merge-base', mergeBase)
          }
          argv.push(base, reviewHead)
          const run = (env: NodeJS.ProcessEnv | undefined) =>
            gitExecFileAsync(argv, { ...gitOptions, ...(env ? { env: offlineGitEnv(env) } : {}) })
          try {
            // Quarantine the throwaway merged tree; probe support before older Git sees a quarantine.
            const { stdout } = capabilities.isKnownSupported('merge-tree-write-tree')
              ? await createLocalGitObjectQuarantine(repoPath, localGitOptions).run(run)
              : await run(undefined)
            return stdout.split('\n', 1)[0].trim() === headTree
          } catch (error) {
            if (
              isUnsupportedMergeTreeWriteTreeError(error) ||
              isUnsupportedMergeTreeMergeBaseError(error)
            ) {
              throw error
            }
            // Conflicts and missing review objects cannot prove equivalence.
            return false
          }
        }
        return capabilities.runWithFallback(
          'merge-tree-write-tree',
          async () => {
            if (await mergedTreeMatches(null)) {
              return true
            }
            const forkPoint = await reviewForkPoint()
            return forkPoint
              ? capabilities.runWithFallback(
                  'merge-tree-merge-base',
                  () => mergedTreeMatches(forkPoint),
                  // Git < 2.40 has no --merge-base.
                  () => reviewDeltaMatches(forkPoint),
                  isUnsupportedMergeTreeMergeBaseError
                )
              : false
          },
          // Git < 2.38.
          deltaProof,
          isUnsupportedMergeTreeWriteTreeError
        )
      }
    )
    if (proven) {
      return 'equivalent'
    }
  }
  return 'unproven'
}
