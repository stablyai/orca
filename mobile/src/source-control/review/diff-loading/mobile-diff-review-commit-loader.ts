import { translate } from '../../../i18n/mobile-i18n'
import { gitCommitCompareRead } from '../../git/mobile-git-read-operations'
import { takeReadWake, useUserOpenRead, userOpenKey } from '../../../query/user-open-intent'
import { refusedRpcMessageOrFallback } from '../../../transport/rpc/rpc-refusal-message'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { ReviewScreenState } from '../diff-state/mobile-diff-review-screen-model'

/** The key a tap opening a commit's file notes, so this review's first commit read may start a stopped WSL distro. */
export const commitReviewOpenKey = (worktreeId: string, commitOid: string) =>
  userOpenKey('git-commit-review', worktreeId, commitOid)

// The reload each commit's review last read, so a reconnect re-reading it stays passive.
const lastReloads = new Map<string, { current: number }>()

function lastReloadFor(key: string) {
  const last = lastReloads.get(key) ?? { current: 0 }
  lastReloads.set(key, last)
  return last
}

function takeCommitReviewWake(worktreeId: string, commitOid: string, reloadNonce: number) {
  const key = commitReviewOpenKey(worktreeId, commitOid)
  return takeReadWake(lastReloadFor(key), key, reloadNonce)
}

/** A reload that never read (host offline) is spent, so the reconnect's read stays passive. */
export function markCommitReviewReloadRead(
  worktreeId: string,
  commitOid: string | null,
  reloadNonce: number
) {
  if (commitOid) {
    lastReloadFor(commitReviewOpenKey(worktreeId, commitOid)).current = reloadNonce
  }
}

/** Ends a commit review's noted open once its review can read, or on close. */
export function useCommitReviewOpenRead(
  worktreeId: string,
  commitOid: string | null,
  live: boolean
) {
  useUserOpenRead(commitReviewOpenKey(worktreeId, commitOid ?? ''), commitOid !== null && live)
}

/** One commit's files, diffed against its parent; notes and viewed state stay with the worktree's changes. */
export async function loadMobileDiffReviewCommitSnapshot(
  client: RpcClient,
  worktreeId: string,
  commitOid: string,
  /** The screen's reload counter: a noted open or a reload may start a stopped WSL distro. */
  reloadNonce = 0
): Promise<ReviewScreenState> {
  const reply = await gitCommitCompareRead.request(client, {
    worktree: `id:${worktreeId}`,
    commitId: commitOid,
    ...(takeCommitReviewWake(worktreeId, commitOid, reloadNonce) ? { wakeWslDistro: true } : {})
  })
  let compared
  try {
    compared = gitCommitCompareRead.interpret(reply)
  } catch (error) {
    throw new Error(
      refusedRpcMessageOrFallback(
        error,
        translate('session.diffReviewLoaders.commitLoadFailed', 'Unable to load this commit')
      )
    )
  }
  // The host answers a commit it can't resolve (rewritten away, or git failed) with a non-ready summary.
  // Without a summary there is no parent to diff against, and an empty parent would show every line as added.
  const summary = compared.summary
  if (!summary || (summary.status !== undefined && summary.status !== 'ready')) {
    throw new Error(
      summary?.errorMessage ||
        translate('session.diffReviewLoaders.commitLoadFailed', 'Unable to load this commit')
    )
  }
  return {
    kind: 'ready',
    status: { entries: [], conflictOperation: 'unknown' },
    branchCompare: null,
    commit: {
      commitOid,
      parentOid: summary.parentOid ?? null,
      entries: compared.entries
    },
    comments: [],
    reviewState: { version: 1, files: {} }
  }
}
