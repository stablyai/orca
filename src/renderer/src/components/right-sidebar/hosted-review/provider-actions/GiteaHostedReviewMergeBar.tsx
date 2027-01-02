import React, { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ExternalLink, GitMerge, LoaderCircle, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  GiteaMergeMethod,
  GiteaMergePrResult,
  GiteaPrDetails
} from '#shared/source-control/gitea/gitea-pr-types'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { Repo } from '#shared/repository/repo-types'
import {
  mergeGiteaPr,
  readGiteaPrMergeDetails
} from '@/runtime/repository-gitea/gitea-pr-merge-client'
import {
  giteaMergeHeadMoved,
  giteaMergeMethodsFrom,
  normalizeGiteaHeadSha
} from '@/runtime/repository-gitea/gitea-pr-merge-request'
import {
  RIGHT_SIDEBAR_MERGE_PRIMARY_BUTTON_CLASS,
  RIGHT_SIDEBAR_PRIMARY_BUTTON_LABEL_CLASS,
  RIGHT_SIDEBAR_SPLIT_ACTION_ROW_CLASS
} from '../../right-sidebar-primary-action-layout'
import {
  giteaMergeAcceptedUnconfirmedToast,
  giteaMergeConfirmationDescription,
  giteaMergeConfirmationTitle,
  giteaMergedToast,
  giteaMergeMethodLabel,
  giteaMergeNotConfirmedToast,
  giteaOpenMergeBoxLabel,
  presentGiteaPRMergeState
} from './gitea-pr-merge-presentation'

export type GiteaHostedReviewMergeReview = Pick<
  HostedReviewInfo,
  'number' | 'state' | 'status' | 'mergeable'
> & {
  headSha?: string | null
  /** Absent when the surface only knows the number; the merge box link is then hidden. */
  url?: string | null
}

function useGiteaMergeDetails(
  repo: Repo,
  number: number,
  shownHeadSha: string | null | undefined,
  refreshGeneration: number
): {
  details: GiteaPrDetails | null
  reading: boolean
  readError: string | null
  reread: () => void
  retry: () => void
} {
  const [details, setDetails] = useState<GiteaPrDetails | null>(null)
  const [reading, setReading] = useState(true)
  const [readError, setReadError] = useState<string | null>(null)
  const [generation, setGeneration] = useState(0)
  // Why: only a Retry the user asked for may wake a stopped WSL distro behind the remote.
  const [wakeReads, setWakeReads] = useState(false)

  useEffect(() => {
    let cancelled = false
    // Why: another pull request may be on screen by the time this one finishes reading.
    setDetails(null)
    setReading(true)
    setReadError(null)
    readGiteaPrMergeDetails(repo, number, { wakeWslDistro: wakeReads })
      .then((next) => {
        if (cancelled) {
          return
        }
        setDetails(next)
        setReadError(next ? null : noRemoteMessage())
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setReadError(error instanceof Error ? error.message : noRemoteMessage())
        }
      })
      .finally(() => {
        if (!cancelled) {
          setReading(false)
        }
      })
    return () => {
      cancelled = true
    }
    // Why: a folder workspace holds many repositories, so the read follows the selected repo record;
    // a panel refresh, shown-head change, or explicit retry must reread the server's merge state.
  }, [repo, number, generation, wakeReads, shownHeadSha, refreshGeneration])

  return {
    details,
    reading,
    readError,
    reread: useCallback(() => setGeneration((value) => value + 1), []),
    retry: useCallback(() => {
      setWakeReads(true)
      setGeneration((value) => value + 1)
    }, [])
  }
}

/** Merges off the component so the React Compiler sees no try/finally inside a render scope. */
async function mergeWithHeadFence(args: {
  repo: Repo
  number: number
  method: GiteaMergeMethod
  headSha: string
}): Promise<GiteaMergePrResult> {
  try {
    return await mergeGiteaPr(args)
  } catch (error) {
    return {
      ok: false,
      code: 'unknown',
      error:
        error instanceof Error
          ? error.message
          : translate('sourceControl.gitea.merge.mergeFailed', 'Merge failed')
    }
  }
}

/**
 * The Gitea merge at the top of the pull request, beside its title and state. The server's own merge
 * settings decide which methods exist, and its current head fences every write.
 */
export function GiteaHostedReviewMergeBar({
  review,
  repo,
  refreshGeneration = 0,
  onRefreshReview
}: {
  review: GiteaHostedReviewMergeReview
  repo: Repo
  /** Advances when the panel refreshes, so the server's merge state is reread even for the same head. */
  refreshGeneration?: number
  /** Lets the surface around the bar reread the review, so its state catches up with the merge. */
  onRefreshReview?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const { details, reading, readError, reread, retry } = useGiteaMergeDetails(
    repo,
    review.number,
    review.headSha,
    refreshGeneration
  )
  const actionKey = `${review.number}::${normalizeGiteaHeadSha(review.headSha) ?? ''}::${refreshGeneration}`
  const [actionError, setActionError] = useState<{ key: string; message: string } | null>(null)
  const [merging, setMerging] = useState<GiteaMergeMethod | null>(null)
  const visibleActionError = actionError?.key === actionKey ? actionError.message : null

  const presentation = presentGiteaPRMergeState(details, review, t)
  const { methods, defaultMethod } = giteaMergeMethodsFrom(details)
  const mergeBoxUrl = review.url?.trim() ? review.url : null
  // The server's answer names the head it would merge; the branch read's head is that same commit.
  const headSha = normalizeGiteaHeadSha(details?.headSha ?? review.headSha)
  const optionsReason =
    methods.length === 0 ? (reading ? loadingMergeOptions(t) : noMergeOptions(t)) : null
  // Why: the panel may still show an older commit than the server read; a merge would land somewhere unseen.
  const headReason =
    headSha === null
      ? headUnknown(t)
      : giteaMergeHeadMoved(review.headSha, details?.headSha)
        ? headMoved(t)
        : null
  const disabledReason = !presentation.directMergeAvailable
    ? presentation.tooltip
    : (optionsReason ?? headReason)
  const primaryDisabled = merging !== null || disabledReason !== null
  const primaryLabel =
    merging !== null
      ? t('auto.components.right.sidebar.HostedReviewActions.d2ca293f3d', 'Working...')
      : presentation.directMergeAvailable && defaultMethod
        ? giteaMergeMethodLabel(defaultMethod, t)
        : presentation.label
  const mergeDisabled =
    merging !== null || !presentation.directMergeAvailable || headReason !== null

  const handleMerge = useCallback(
    async (method: GiteaMergeMethod) => {
      if (headSha === null) {
        return
      }
      const confirmed = await confirm({
        title: giteaMergeConfirmationTitle(method, review.number, t),
        description: giteaMergeConfirmationDescription(t),
        confirmLabel: giteaMergeMethodLabel(method, t)
      })
      if (!confirmed) {
        return
      }
      setMerging(method)
      setActionError(null)
      const result = await mergeWithHeadFence({
        repo,
        number: review.number,
        method,
        headSha
      })
      setMerging(null)
      if (!result.ok) {
        // Why: the host's refusal names the rule that stopped it; the panel shows it beside the button.
        setActionError({ key: actionKey, message: result.error })
        if (result.code === 'head_moved') {
          onRefreshReview?.()
          reread()
        }
        return
      }
      if (result.merged === true) {
        toast.success(giteaMergedToast(t))
      } else if (result.merged === null) {
        toast.info(giteaMergeAcceptedUnconfirmedToast(t))
      } else {
        toast.warning(giteaMergeNotConfirmedToast(t))
      }
      onRefreshReview?.()
      reread()
    },
    [actionKey, confirm, headSha, onRefreshReview, reread, repo, review.number, t]
  )

  // A merged or closed review has nothing left to merge; its row keeps the checks it already shows.
  if (details?.state === 'merged' || details?.state === 'closed') {
    return null
  }

  return (
    <div className="space-y-1.5">
      <TooltipProvider>
        <div className={RIGHT_SIDEBAR_SPLIT_ACTION_ROW_CLASS}>
          <Tooltip>
            <TooltipTrigger asChild>
              {/* The span receives tooltip pointer events when the merge button is disabled. */}
              <span
                className={cn(
                  'inline-flex min-w-0 max-w-full shrink',
                  primaryDisabled && 'cursor-not-allowed'
                )}
              >
                <Button
                  type="button"
                  size="xs"
                  className={cn(
                    'rounded-r-none px-3 text-[11px]',
                    RIGHT_SIDEBAR_MERGE_PRIMARY_BUTTON_CLASS,
                    'bg-green-600 text-white hover:bg-green-700',
                    'disabled:opacity-50 disabled:cursor-not-allowed'
                  )}
                  onClick={() => {
                    const method = defaultMethod ?? methods[0]
                    if (method) {
                      void handleMerge(method)
                    }
                  }}
                  disabled={primaryDisabled}
                >
                  {merging !== null ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <GitMerge className="size-3.5" />
                  )}
                  <span className={RIGHT_SIDEBAR_PRIMARY_BUTTON_LABEL_CLASS}>{primaryLabel}</span>
                </Button>
              </span>
            </TooltipTrigger>
            {primaryDisabled ? (
              <TooltipContent side="bottom" sideOffset={4}>
                {disabledReason ?? presentation.tooltip}
              </TooltipContent>
            ) : null}
          </Tooltip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="xs"
                className={cn(
                  'rounded-l-none border-l border-green-700/50 px-1.5 shrink-0',
                  'bg-green-600 text-white hover:bg-green-700',
                  'disabled:opacity-50 disabled:cursor-not-allowed'
                )}
                disabled={merging !== null || methods.length === 0}
                aria-label={t('sourceControl.gitea.merge.optionsTitle', 'Merge options')}
                title={t('sourceControl.gitea.merge.optionsTitle', 'Merge options')}
              >
                <ChevronDown className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {methods.map((method) => (
                <DropdownMenuItem
                  key={method}
                  disabled={mergeDisabled}
                  onSelect={() => void handleMerge(method)}
                >
                  <GitMerge className="size-3.5" />
                  {giteaMergeMethodLabel(method, t)}
                </DropdownMenuItem>
              ))}
              {methods.length > 0 ? <DropdownMenuSeparator /> : null}
              {mergeBoxUrl ? (
                <DropdownMenuItem onSelect={() => openAppHttpLink(mergeBoxUrl)}>
                  <ExternalLink className="size-3.5" />
                  {giteaOpenMergeBoxLabel(t)}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TooltipProvider>
      {!reading && disabledReason ? (
        <div className="text-[10px] text-muted-foreground break-words">{disabledReason}</div>
      ) : null}
      {(visibleActionError ?? readError) ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <div role="alert" className="min-w-0 text-[10px] text-destructive break-words">
            {visibleActionError ?? readError}
          </div>
          {readError && !visibleActionError ? (
            <Button type="button" variant="ghost" size="xs" onClick={retry} disabled={reading}>
              {reading ? (
                <LoaderCircle className="size-3 animate-spin" />
              ) : (
                <RefreshCw className="size-3" />
              )}
              {t('common.retry', 'Retry')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function loadingMergeOptions(t: Translate): string {
  return t('sourceControl.gitea.merge.loadingOptions', 'Loading merge options...')
}

function noMergeOptions(t: Translate): string {
  return t(
    'sourceControl.gitea.merge.noMergeOptions',
    'Gitea did not report a merge method for this pull request'
  )
}

function headUnknown(t: Translate): string {
  return t(
    'sourceControl.gitea.merge.headUnknown',
    'Refresh the pull request before merging: its latest commit is not loaded yet.'
  )
}

function headMoved(t: Translate): string {
  return t(
    'sourceControl.gitea.merge.headMoved',
    'The pull request received new commits. Refresh, then merge again.'
  )
}

function noRemoteMessage(): string {
  return translate(
    'sourceControl.gitea.merge.noRemote',
    'This repository does not answer as Gitea, so there is nothing to merge here.'
  )
}
