import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { PRCheckDetail } from '../../../../../../src/shared/github/checks/check-types'
import type { GitLabProjectRef } from '../../../../../../src/shared/gitlab/gitlab-types'
import {
  gitLabJobCanHaveTrace,
  gitLabJobTraceToCheckRunDetails
} from '../../../../../../src/shared/source-control/checks/gitlab/gitlab-job-trace-check-details'
import { translate } from '../../../../i18n/mobile-i18n'
import { fetchPRCheckDetails } from '../../github-operations/github-pr-rpc'
import type { GitHubPrRepoSlug } from '../../github-operations/github-pr-repo-slug'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { fetchGitLabJobTrace } from '../mobile-gitlab-mr-rpc'
import type { PrSidebarProvider } from '../mobile-pr-sidebar-state'
import type { DetailEntry } from './PRCheckDetail'
import { prCheckKey } from './pr-checks-presentation'
import type { PrTabScope } from '../pr-tab-requests'

const NO_DETAILS: Record<string, DetailEntry> = {}

// Check details outlive the Checks screen, so going back and in again does not refetch them; they belong to one
// PR incarnation, so a held read for fork A can never fill upstream B or a later A again.
export function usePrCheckRunDetails({
  owner: detailsOwner,
  provider = 'github',
  client,
  worktreeId,
  prRepo,
  gitlabProject = null
}: {
  owner: PrTabScope
  provider?: PrSidebarProvider
  client: RpcClient | null
  worktreeId: string
  prRepo: GitHubPrRepoSlug | null
  gitlabProject?: GitLabProjectRef | null
}) {
  const [detailsState, setDetailsState] = useState<{
    owner: PrTabScope
    entries: Record<string, DetailEntry>
  }>({ owner: detailsOwner, entries: {} })
  const checkDetails = detailsState.owner === detailsOwner ? detailsState.entries : NO_DETAILS
  // Read through a ref so the fetch starts here, not inside a state updater React may replay.
  const checkDetailsRef = useRef(checkDetails)
  useLayoutEffect(() => {
    checkDetailsRef.current = checkDetails
  })
  const ensureCheckDetail = useCallback(
    (check: PRCheckDetail, options?: { wakeWslDistro?: boolean }) => {
      const key = prCheckKey(check)
      const existing = checkDetailsRef.current[key]
      // Failed reads and pending-job placeholders re-read on next open; terminal loaded and in-flight reads stay cached.
      if (
        (existing &&
          existing.status !== 'error' &&
          !(existing.status === 'loaded' && existing.transient)) ||
        !client
      ) {
        return
      }
      const loading: DetailEntry = { status: 'loading' }
      checkDetailsRef.current = { ...checkDetailsRef.current, [key]: loading }
      setDetailsState((prev) => ({
        owner: detailsOwner,
        entries: { ...(prev.owner === detailsOwner ? prev.entries : NO_DETAILS), [key]: loading }
      }))
      const readDetail = async (): Promise<DetailEntry> => {
        if (typeof check.gitlabJobId === 'number') {
          if (!gitLabJobCanHaveTrace(check)) {
            return {
              status: 'loaded',
              transient: true,
              details: gitLabJobTraceToCheckRunDetails(check, '', {
                emptyTrace: translate(
                  'pullRequest.checksSection.emptyJobLog',
                  'No job log available yet.'
                )
              })
            }
          }
          const outcome = await fetchGitLabJobTrace(client, worktreeId, {
            jobId: check.gitlabJobId,
            projectRef: check.gitlabJobProjectRef ?? gitlabProject
          })
          if (!outcome.ok) {
            return { status: 'error', message: outcome.error }
          }
          const details = gitLabJobTraceToCheckRunDetails(check, outcome.result, {
            emptyTrace: translate(
              'pullRequest.checksSection.emptyJobLog',
              'No job log available yet.'
            )
          })
          return check.status === 'completed'
            ? { status: 'loaded', details }
            : { status: 'loaded', transient: true, details }
        }
        if (provider === 'gitlab') {
          return { status: 'loaded', details: null }
        }
        const outcome = await fetchPRCheckDetails(client, worktreeId, {
          checkRunId: check.checkRunId,
          workflowRunId: check.workflowRunId,
          checkName: check.name,
          url: check.url,
          prRepo,
          ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
        })
        return outcome.ok
          ? { status: 'loaded', details: outcome.result }
          : { status: 'error', message: outcome.error }
      }
      void readDetail()
        .catch((err: unknown): DetailEntry => ({ status: 'error', message: String(err) }))
        .then((entry) =>
          setDetailsState((current) =>
            current.owner === detailsOwner
              ? { owner: detailsOwner, entries: { ...current.entries, [key]: entry } }
              : current
          )
        )
    },
    [client, detailsOwner, gitlabProject, prRepo, provider, worktreeId]
  )

  return { checkDetails, ensureCheckDetail }
}
