import React, { useEffect, useRef, useState } from 'react'
import { Plus, RotateCw, Tag } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { SkeletonBar } from '@/components/ui/skeleton-bar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { MultiSelectList } from '@/components/github/PRFilterPickers'
import { callSidebarGitHub } from '../review-data/use-pull-request-sidebar-details'
import {
  EmptyProjectCell,
  ProjectLabelChip
} from '@/components/github-project/cells/ProjectCellValueEditors'
import { colorHex } from '@/components/github-project/cells/project-cell-chip-colors'
import { useTranslate } from '@/i18n/use-translate'
import { localizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import {
  classifyHostedReviewWriteFailure,
  toastHostedReviewWriteFailure
} from '../../hosted-review/provider-actions/hosted-review-write-failure'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readHostedReviewLabelCandidates } from '@/runtime/source-control/reviews/hosted-review-properties-client'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { githubProjectHost } from '../../../../../../shared/github/projects/project-identity'
import type { GitHubRepositoryIdentity } from '../../../../../../shared/github/repositories/repository-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostedReviewLabel } from '../../../../../../shared/rpc-contract/source-control/hosted-review-params'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { PullRequestLabelEdits, type LabelDelta } from '../review-data/pull-request-label-edits'
import type { HostedReviewAccess } from '../review-data/use-hosted-review-access'
import {
  COUNT_PILL,
  COUNT_PILL_STATIC,
  FOCUS_RING,
  PropertyRow,
  useGridAnchoredSurface
} from './pull-request-property-grid'
import { useWrapFit } from './use-wrap-fit'

type Review = Pick<HostedReviewInfo, 'provider' | 'number' | 'gitlabProject'>

/** Carries the provider's error code so the shared mapping can tell refusals from outages. */
class LabelWriteError extends Error {
  constructor(
    message: string,
    readonly errorCode?: string
  ) {
    super(message)
  }
}

function failureOf(result: { error: string; errorCode?: unknown }): LabelWriteError {
  const code = typeof result.errorCode === 'string' ? result.errorCode : undefined
  return new LabelWriteError(codeHostErrorText(result) ?? result.error, code)
}

function writeLabels(repo: Repo, review: Review, prRepo: GitHubRepositoryIdentity | null) {
  return async ({ add, remove }: LabelDelta): Promise<void> => {
    const updates = { addLabels: add, removeLabels: remove }
    if (review.provider === 'gitlab') {
      const result = await gitLabApiFor({
        repoPath: repo.path,
        repoOwnerExecutionHostId: getRepoExecutionHostId(repo)
      }).updateMR({
        repoPath: repo.path,
        repoId: repo.id,
        iid: review.number,
        projectRef: review.gitlabProject,
        updates
      })
      if (!result.ok) {
        throw failureOf(result)
      }
      return
    }
    if (!prRepo) {
      throw new LabelWriteError('Unable to identify this pull request. Reload and try again.')
    }
    const result = await callSidebarGitHub(
      repo,
      'github.updateIssue',
      { number: review.number, updates },
      window.api.gh.updateIssue,
      { ownerRepo: prRepo }
    )
    if (!result.ok) {
      throw failureOf(result)
    }
  }
}

/** Choices load each time the picker opens; a failed load is not an empty list. */
function useLabelChoices(
  repo: Repo | null,
  review: Review,
  prRepo: GitHubRepositoryIdentity | null,
  failedCopy: string
) {
  const [st, setSt] = useState<{
    labels: HostedReviewLabel[]
    loading: boolean
    error: string | null
  }>({ labels: [], loading: false, error: null })
  const seq = useRef(0)
  const load = () => {
    const target =
      review.provider === 'gitlab' && review.gitlabProject
        ? { provider: 'gitlab' as const, number: review.number, projectRef: review.gitlabProject }
        : prRepo
          ? {
              provider: 'github' as const,
              number: review.number,
              prRepo: { ...prRepo, host: githubProjectHost(prRepo.host) }
            }
          : null
    if (!target || !repo) {
      return
    }
    setSt((x) => ({ ...x, loading: true, error: null }))
    // A slower earlier open must not overwrite the answer to the latest one.
    const mine = ++seq.current
    readHostedReviewLabelCandidates(repo, target).then(
      (labels) => mine === seq.current && setSt({ labels, loading: false, error: null }),
      (error: unknown) =>
        mine === seq.current &&
        setSt({
          labels: [],
          loading: false,
          error: error instanceof Error && error.message ? error.message : failedCopy
        })
    )
  }
  return { ...st, load }
}

export function LabelsPropertyRow(props: {
  repo: Repo | null
  review: Review & Pick<HostedReviewInfo, 'state'>
  prRepo: GitHubRepositoryIdentity | null
  access: HostedReviewAccess | null
  /** Names from the details read, for servers whose access read has no labels. */
  fallbackNames: string[] | null
  loading: boolean
  error: boolean
  onRetry: () => void
  onSaved: (labels: HostedReviewLabel[]) => void
  /** A failed save may still have landed, so the owner re-reads. */
  onSaveFailed: () => void
}): React.JSX.Element | null {
  const { repo, review, prRepo, access } = props
  const t = useTranslate()
  const applied =
    access && access !== 'legacy' && access.labels
      ? access.labels
      : props.fallbackNames?.map((name) => ({ name, color: '' }))
  const canEdit = Boolean(
    repo && access && access !== 'legacy' && access.labels && access.canEditLabels
  )
  // The shown names live in state: a view read off the mutable owner could be memoized stale.
  const [view, setView] = useState<string[] | null>(null)
  const choices = useLabelChoices(
    repo,
    review,
    prRepo,
    t('pullRequestSidebar.labelsLoadFailed', "Couldn't load labels")
  )
  const colors = new Map<string, string>()
  for (const l of [...(applied ?? []), ...choices.labels]) {
    if (l.color || !colors.has(l.name)) {
      colors.set(l.name, l.color)
    }
  }
  const [edits] = useState(() =>
    repo
      ? new PullRequestLabelEdits(applied?.map((l) => l.name) ?? [], {
          scoped: review.provider === 'gitlab',
          write: writeLabels(repo, review, prRepo),
          schedule: (run, ms) => {
            const timer = window.setTimeout(run, ms)
            return () => window.clearTimeout(timer)
          },
          onChange: setView,
          onSaved: () => {},
          onFailed: () => {}
        })
      : null
  )
  const failedCopy = t('pullRequestSidebar.labelsSaveFailed', "Couldn't update labels")
  const failureCopy = {
    reviewLabel: localizedHostedReviewCopy(review.provider === 'gitlab' ? 'gitlab' : 'github', t)
      .reviewLabel,
    hostName: review.provider === 'gitlab' ? 'GitLab' : 'GitHub'
  }
  // Saves settle after later renders, so they report with this render's colors and owner callback.
  useEffect(() => {
    edits?.setHandlers({
      onSaved: (names) =>
        props.onSaved(names.map((name) => ({ name, color: colors.get(name) ?? '' }))),
      onFailed: (retry, failure) => {
        props.onSaveFailed()
        toastHostedReviewWriteFailure(
          failedCopy,
          classifyHostedReviewWriteFailure(failure, failureCopy),
          retry
        )
      },
      canRetry: () => canEdit
    })
  })
  const appliedKey = applied?.map((l) => l.name).join('\n') ?? ''
  useEffect(() => {
    edits?.rebase(appliedKey ? appliedKey.split('\n') : [])
  }, [edits, appliedKey])
  useEffect(() => {
    edits?.mount()
    return () => edits?.dispose()
  }, [edits])
  const { open, setOpen, setTrigger, contentProps } = useGridAnchoredSurface()
  const names = (edits && view) ?? applied?.map((l) => l.name) ?? []
  const { measureRef, fit } = useWrapFit(2, `${canEdit ? 1 : 0}:${names.join('\n')}`)
  const label = t('pullRequestSidebar.labelsLabel', 'Labels')
  const addLabel = t('pullRequestSidebar.addLabels', 'Add labels')
  const onOpenChange = (next: boolean) => {
    setOpen(next)
    if (next) {
      choices.load()
    } else {
      edits?.close()
    }
  }
  const toggleOpen = () => onOpenChange(!open)
  if (!applied) {
    return props.loading || props.error ? (
      <PropertyRow icon={<Tag />} label={label}>
        {props.loading ? (
          <SkeletonBar tone="muted" className="h-3 w-[88px]" />
        ) : (
          <>
            <span className="text-muted-foreground">
              {t('pullRequestSidebar.labelsLoadFailed', "Couldn't load labels")}
            </span>
            <Button type="button" variant="ghost" size="xs" onClick={props.onRetry}>
              <RotateCw className="size-3" />
              {t('pullRequestSidebar.retry', 'Retry')}
            </Button>
          </>
        )}
      </PropertyRow>
    ) : null
  }
  // Two lines at most; the last slot left on line two holds the +N pill and the add button.
  const keep =
    fit === null || fit >= names.length + (canEdit ? 1 : 0) ? names.length : fit - (canEdit ? 2 : 1)
  const visible = names.slice(0, Math.max(1, keep))
  const hidden = names.slice(visible.length)
  const chip = (name: string, measure = false) => (
    <ProjectLabelChip
      key={name}
      size="md"
      label={{ name, color: colors.get(name) ?? '' }}
      title={measure ? undefined : name}
      {...(measure ? { 'data-fit-item': true } : {})}
    />
  )
  const readOnlyTip = t(
    'pullRequestSidebar.labelsReadOnly',
    "You can't edit labels on this repository"
  )
  const chips = canEdit
    ? visible.map((name) => (
        <button
          key={name}
          type="button"
          className={`max-w-full rounded-full ${FOCUS_RING}`}
          onClick={toggleOpen}
        >
          {chip(name)}
        </button>
      ))
    : // Each chip carries the tooltip so the chips and +N stay in one wrapping line box.
      (names.length ? visible : [null]).map((name) => (
        <Tooltip key={name ?? ''}>
          <TooltipTrigger asChild>
            <span className="inline-flex min-w-0 max-w-full">
              {name ? (
                chip(name)
              ) : (
                <span className="text-muted-foreground">
                  {t('auto.components.github.PRFilterSections.de26e2eb06', 'No labels')}
                </span>
              )}
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {readOnlyTip}
          </TooltipContent>
        </Tooltip>
      ))
  return (
    <PropertyRow icon={<Tag />} label={label}>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverAnchor asChild>
          <span
            ref={setTrigger}
            className="relative flex min-w-0 flex-1 flex-wrap items-center gap-x-1"
          >
            <span
              ref={measureRef}
              aria-hidden
              className="pointer-events-none invisible absolute inset-x-0 top-0 flex flex-wrap items-center gap-x-1"
            >
              {names.map((name) => chip(name, true))}
              {canEdit && <span data-fit-item className="inline-block size-6" />}
            </span>
            {!names.length && canEdit ? (
              <button
                type="button"
                className={`cursor-pointer rounded-md ${FOCUS_RING}`}
                onClick={toggleOpen}
              >
                <EmptyProjectCell label={addLabel} />
              </button>
            ) : (
              chips
            )}
            {hidden.length > 0 &&
              (canEdit ? (
                <button type="button" className={COUNT_PILL} onClick={toggleOpen}>
                  +{hidden.length}
                </button>
              ) : (
                <span className={COUNT_PILL_STATIC} title={hidden.join(', ')}>
                  +{hidden.length}
                </span>
              ))}
            {canEdit && names.length > 0 && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={addLabel}
                    onClick={toggleOpen}
                  >
                    <Plus className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={4}>
                  {addLabel}
                </TooltipContent>
              </Tooltip>
            )}
          </span>
        </PopoverAnchor>
        {canEdit && (
          <PopoverContent {...contentProps}>
            {/* With applied labels the list is never empty, so a failed load needs its own line. */}
            {choices.error && names.length > 0 && (
              <div className="px-3 pt-2 text-xs text-destructive">{choices.error}</div>
            )}
            <MultiSelectList
              options={[
                ...new Set([
                  ...choices.labels.map((l) => l.name),
                  ...(applied ?? []).map((l) => l.name),
                  ...names
                ])
              ].map((name) => ({ key: name, primary: name }))}
              selected={names}
              loading={choices.loading}
              error={choices.error}
              clearable={false}
              searchPlaceholder={t('pullRequestSidebar.searchLabels', 'Search labels')}
              emptyText={t('auto.components.github.PRFilterSections.de26e2eb06', 'No labels')}
              renderOption={(opt) => (
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className="size-2.5 shrink-0 rounded-full bg-muted-foreground/60"
                    style={
                      colors.get(opt.key)
                        ? { backgroundColor: colorHex(colors.get(opt.key) ?? '') }
                        : undefined
                    }
                  />
                  <span className="truncate">{opt.primary}</span>
                </span>
              )}
              onChange={(_next, selection) => selection && edits?.toggle(selection.value)}
            />
          </PopoverContent>
        )}
      </Popover>
    </PropertyRow>
  )
}
