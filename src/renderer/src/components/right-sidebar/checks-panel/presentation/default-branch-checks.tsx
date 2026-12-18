import React, { useCallback, useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { readBranchTipChecks } from '@/store/github/checks/branch-tip-checks'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { appStoreActions } from '@/store/actions'
import type {
  BranchTipChecks,
  PRCheckDetail,
  PRCheckRunDetails
} from '../../../../../../shared/github/checks/check-types'
import type { ChecksPanelEmptyContentModel } from './empty-content-props'
import { ChecksList } from './checks-list'

// Matches the PR checks timer's base interval.
const POLL_MS = 60_000

type TipState = { key: string; data?: BranchTipChecks; error?: string }

export function DefaultBranchChecks({
  model
}: {
  model: Pick<
    ChecksPanelEmptyContentModel,
    'repo' | 'branch' | 'isPanelVisible' | 'hostedReviewCreation' | 'hostedReviewCreateProvider'
  >
}): React.JSX.Element | null {
  const { repo, branch, isPanelVisible } = model
  // Only where the default_branch blocker stands in for a PR on a GitHub repo.
  const shown =
    model.hostedReviewCreation?.blockedReason === 'default_branch' &&
    model.hostedReviewCreateProvider === 'github'
  const repoKey = repo ? `${repo.id}|${branch}` : ''
  const [state, setState] = useState<TipState>({ key: '' })
  useEffect(() => {
    if (!shown || !repo || !branch || !isPanelVisible) {
      return
    }
    let cancelled = false
    const read = (first: boolean): void => {
      readBranchTipChecks(repo, branch, { noCache: !first, wakeWslDistro: first })
        .then((data) => !cancelled && setState({ key: repoKey, data }))
        .catch((err: unknown) => {
          if (!cancelled) {
            const message = err instanceof Error ? err.message : String(err)
            setState((current) => ({ key: repoKey, data: current.data, error: message }))
          }
        })
    }
    read(true)
    const stop = installWindowVisibilityInterval({
      run: () => read(false),
      intervalMs: POLL_MS,
      slowWhileUnfocused: true
    })
    return () => {
      cancelled = true
      stop()
    }
  }, [shown, repo, branch, repoKey, isPanelVisible])

  const current = state.key === repoKey ? state : { key: repoKey }
  const loadDetails = useCallback(
    (check: PRCheckDetail): Promise<PRCheckRunDetails | null> =>
      repo
        ? appStoreActions.fetchPRCheckDetails(
            repo.path,
            {
              checkRunId: check.checkRunId,
              workflowRunId: check.workflowRunId,
              checkName: check.name,
              url: check.url,
              prRepo: current.data?.repository ?? null
            },
            { repoId: repo.id }
          )
        : Promise.resolve(null),
    [repo, current.data?.repository]
  )
  if (!shown) {
    return null
  }
  return (
    <DefaultBranchChecksView
      branch={branch}
      data={current.data}
      error={current.error}
      onLoadCheckDetails={loadDetails}
    />
  )
}

export function DefaultBranchChecksView({
  branch,
  data,
  error,
  onLoadCheckDetails
}: {
  branch: string
  data?: BranchTipChecks
  error?: string
  onLoadCheckDetails?: (check: PRCheckDetail) => Promise<PRCheckRunDetails | null>
}): React.JSX.Element {
  const t = useTranslate()
  const commitUrl = data?.url ?? null
  return (
    <div className="mt-4 -mx-4 border-t border-border">
      <div className="flex items-center gap-2 px-3 py-2 text-[11px] text-muted-foreground">
        <span className="truncate text-foreground">{branch}</span>
        {data &&
          (commitUrl ? (
            <a
              href={commitUrl}
              onClick={openAppHttpLinkFromAnchor}
              className="font-mono hover:text-foreground"
            >
              {data.sha.slice(0, 7)}
            </a>
          ) : (
            <span className="font-mono">{data.sha.slice(0, 7)}</span>
          ))}
      </div>
      {error && (
        <div className="px-3 pb-2 text-[11px] break-words text-muted-foreground">
          {t('checksPanel.defaultBranch.error', 'Could not read branch checks: {{message}}', {
            message: error
          })}
        </div>
      )}
      <ChecksList
        checks={data?.checks ?? []}
        checksError={null}
        checksLoading={!data && !error}
        checksRead={Boolean(data)}
        onLoadCheckDetails={onLoadCheckDetails}
        githubRepository={data?.repository ?? null}
        checkDetailsContextKey={`default-branch:${branch}:${data?.sha ?? ''}`}
      />
    </div>
  )
}
