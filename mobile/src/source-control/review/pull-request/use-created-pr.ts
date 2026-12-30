import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { PRCheckDetail } from '../../../../../src/shared/github/checks/check-types'
import type { PRInfo } from '../../../../../src/shared/github/pull-requests/pull-request-types'
import { normalizeHostedReviewHeadRef } from '../../../../../src/shared/source-control/hosted-review/hosted-review-refs'
import { hostQueryKey } from '../../../query/host-query-key'
import {
  prChecksQuery,
  prQueryKeys,
  prRepoParams,
  type PrChecksInput,
  type PrQueryScope
} from './mobile-pr-queries'
import type { PrBranchReview, PrSidebarState } from './mobile-pr-sidebar-state'
import type { PrTabScope } from './pr-tab-requests'
import type { PrSidebarLoadOptions } from './use-mobile-pr-sidebar-controller'

type CreatedPr = {
  provider: string
  /** Absent when the host found one already open. */
  number?: number
  url: string
  title: string
  base: string
  draft: boolean
}

type Input = {
  state: PrSidebarState
  queries: PrQueryScope | null
  gitBranch: string | null
  headSha: string | null
  refetch: (options?: PrSidebarLoadOptions) => Promise<void>
  onShowCreated?: () => void
}

/** Shows a PR as soon as it exists, from what was typed; the read that follows fills in the rest.
 *  `branchScope`: the branch on screen. One created for a branch since left is only read. */
export function useCreatedPr(input: Input, branchScope: PrTabScope) {
  const queryClient = useQueryClient()
  // While its first read is out, "No pull request yet" would be wrong.
  const [readingFor, setReadingFor] = useState<PrTabScope | null>(null)
  const latestRef = useRef({ ...input, branchScope })
  useLayoutEffect(() => {
    latestRef.current = { ...input, branchScope }
  })
  const showCreated = useCallback(
    (created: CreatedPr) => {
      if (created.provider !== 'github' && created.provider !== 'gitlab') {
        return
      }
      const latest = latestRef.current
      if (latest.branchScope === branchScope) {
        putCreatedPr(queryClient, latest, created)
        latest.onShowCreated?.()
      }
      setReadingFor(branchScope)
      void latest
        .refetch({ includeDetails: true })
        .finally(() => setReadingFor((current) => (current === branchScope ? null : current)))
    },
    [branchScope, queryClient]
  )
  const state: PrSidebarState =
    readingFor === branchScope && input.state.kind === 'none' ? { kind: 'loading' } : input.state
  return { state, showCreated }
}

// A GitLab review is keyed by its project, which only the host's own read names, so it waits for that.
function putCreatedPr(
  queryClient: QueryClient,
  { queries, gitBranch, headSha }: Input,
  { provider, number, url, title, base, draft }: CreatedPr
): void {
  const { summaryKey } = prQueryKeys(queries)
  if (provider !== 'github' || !number || !queries || !summaryKey) {
    return
  }
  const pr: PRInfo = {
    number,
    url,
    title,
    state: draft ? 'draft' : 'open',
    checksStatus: 'pending',
    mergeable: 'UNKNOWN',
    // GitHub's own time comes with the first read; a guess would read the details twice.
    updatedAt: '',
    baseRefName: base,
    ...(gitBranch ? { headRefName: normalizeHostedReviewHeadRef(gitBranch) } : {})
  }
  const checksInput: PrChecksInput = { ...prRepoParams(null), number, head: headSha }
  // No checks yet, and already out of date, so they are read at once.
  queryClient.setQueryData<PRCheckDetail[]>(
    hostQueryKey(queries.host.hostId, prChecksQuery.family, queries.target, checksInput),
    [],
    { updatedAt: 0 }
  )
  queryClient.setQueryData<PrBranchReview>(summaryKey, {
    kind: 'found',
    provider: 'github',
    pr,
    pushTarget: null,
    linkedPRNumber: number
  })
}
