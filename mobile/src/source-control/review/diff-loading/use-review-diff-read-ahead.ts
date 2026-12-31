import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { shouldIgnoreTrimWhitespace } from '#shared/source-control/diff/diff-whitespace'
import { useWorkspaceExecutionHost } from '../../../navigation/workspace-execution-host'
import { prefetchHostQuery } from '../../../query/host-query'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileDiffFileTarget } from '../../panel/use-mobile-source-control-openers'
import { useMobileSourceControlSettings } from '../../settings/mobile-source-control-settings'
import { findMobileDiffReviewInitialIndex } from '../diff-state/mobile-diff-review-positioning'
import { buildMobileDiffReviewQueue } from '../diff-state/mobile-diff-review-queue'
import { mobileReviewDiffInput } from './mobile-diff-review-loaders'
import { readOpeningReview } from './mobile-diff-review-opening'
import {
  isLikelyHeavyDiffItem,
  neighbourDiffQuery,
  trimKeptDiffs
} from './use-mobile-diff-review-diff-loading'

/** Reads a row's diff before it is opened, so the screen finds it on its way or here; null for one it leaves alone. */
export function useReviewDiffReadAhead(
  hostId: string,
  client: RpcClient | null,
  connState: ConnectionState,
  worktreeId: string
): (target: MobileDiffFileTarget) => Promise<void> | null {
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const { diffShowWhitespace } = useMobileSourceControlSettings(hostId, client, connState).settings
  return useCallback(
    (file) => {
      const target = { exec, worktree: worktreeId }
      const commitOid = file.kind === 'commit' ? file.commitOid : null
      const review =
        client && connState === 'connected'
          ? readOpeningReview(queryClient, hostId, target, commitOid)
          : null
      if (!client || !review) {
        return null
      }
      const isFile = ({ path }: { path: string }) => path === file.filePath
      const { summary, entries } = review.branchCompare ?? {}
      const rows = buildMobileDiffReviewQueue({
        worktreeId,
        statusEntries: review.status.entries.filter(isFile),
        branchEntries: entries?.filter(isFile) ?? [],
        branchHeadOid: summary?.headOid,
        branchMergeBase: summary?.mergeBase,
        commitEntries: review.commit?.entries.filter(isFile),
        comments: [],
        reviewState: review.reviewState
      })
      const area = file.kind === 'commit' ? 'commit' : file.area
      const item =
        rows[findMobileDiffReviewInitialIndex(rows, { filePath: file.filePath, area })] ?? null
      if (!item || isLikelyHeavyDiffItem(item)) {
        return null
      }
      const input = mobileReviewDiffInput(item, {
        branchCompare: review.branchCompare,
        commit: review.commit ?? null,
        ignoreTrimWhitespace: shouldIgnoreTrimWhitespace(diffShowWhitespace)
      })
      const host = { hostId, client }
      return prefetchHostQuery(queryClient, neighbourDiffQuery, host, target, input).then(() =>
        trimKeptDiffs(queryClient)
      )
    },
    [client, connState, diffShowWhitespace, exec, hostId, queryClient, worktreeId]
  )
}
