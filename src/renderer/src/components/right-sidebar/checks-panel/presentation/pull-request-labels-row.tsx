import { useEffect, useState, useSyncExternalStore } from 'react'
import { Tag, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { GitHubLabelChip } from '@/components/github/github-label-chip'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  getHostedReviewPropertiesCacheKey,
  readHostedReviewLabelCandidates
} from '@/runtime/source-control/reviews/hosted-review-properties-client'
import type { Repo } from '#shared/repository/repo-types'
import type {
  HostedReviewLabel,
  HostedReviewPropertiesParams
} from '#shared/rpc-contract/source-control/hosted-review-params'
import {
  hasGitLabScopeConflict,
  type LabelEditsOwner,
  pullRequestLabelEditsFor
} from '../review-data/pull-request-label-edits'
import type { SidebarDetailState } from '../review-data/pull-request-sidebar-detail-state'
import { updateHostedReviewLabels } from '../review-data/update-hosted-review-labels'
import { PullRequestLabelPicker } from './pull-request-label-picker'

type PullRequestLabelsRowProps = {
  repo: Repo
  /** The exact review shown; its edits always go to it. */
  target: HostedReviewPropertiesParams['target']
  labels: SidebarDetailState<HostedReviewLabel[]>
  canEdit: boolean
  /** The panel the label list must stay inside. */
  boundary: Element | null
  /** Puts a confirmed save into the review's cached properties. */
  setLabels: (labels: HostedReviewLabel[]) => void
  onReload: () => void
}

function LabelChip({ name, color }: HostedReviewLabel): React.JSX.Element {
  return (
    <GitHubLabelChip
      name={name}
      color={color}
      title={name}
      className="block h-6 max-w-full truncate px-2 py-0 text-xs leading-6 font-normal text-foreground dark:text-foreground"
    />
  )
}

function LoadedLabels({
  reviewKey,
  repo,
  target,
  labels: loadedLabels,
  canEdit,
  boundary,
  setLabels,
  onReload
}: Omit<PullRequestLabelsRowProps, 'labels'> & {
  reviewKey: string
  labels: HostedReviewLabel[]
}): React.JSX.Element {
  const t = useTranslate()
  const saveFailed = t('pullRequestSidebar.couldNotUpdateLabels', "Couldn't update labels")
  const owner: LabelEditsOwner = {
    save: (changes) => updateHostedReviewLabels(repo, target, changes),
    onSaved: (saved) => {
      setLabels(saved)
      // Some GitLab plans keep one label per scope, so only GitLab knows which one stayed.
      if (target.provider === 'gitlab' && hasGitLabScopeConflict(saved)) {
        onReload()
      }
    },
    onFailed: (error, shown) => {
      onReload()
      if (!shown) {
        toast.error(saveFailed, { description: error })
      }
    },
    errorText: (failure) => readIpcErrorDetail(failure) ?? saveFailed
  }
  const [edits] = useState(() => pullRequestLabelEditsFor(reviewKey, loadedLabels, owner))
  useEffect(() => edits.setOwner(owner))
  useEffect(() => edits.rebase(loadedLabels), [edits, loadedLabels])
  const { labels, saving, error } = useSyncExternalStore(edits.subscribe, edits.getSnapshot)

  const chips = labels.map((label) => <LabelChip key={label.name} {...label} />)
  if (!canEdit) {
    return (
      <LabelValues>
        {chips.length > 0 ? (
          chips
        ) : (
          <span className="text-muted-foreground">
            {t('auto.components.github.PRFilterSections.de26e2eb06', 'No labels')}
          </span>
        )}
      </LabelValues>
    )
  }
  const failure = error ? (
    <div role="alert" className="flex w-full items-start gap-2 text-[13px] leading-5">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
      <span className="min-w-0 wrap-anywhere">
        {error}{' '}
        <Button
          type="button"
          variant="link-quiet"
          size="inlineInherit"
          onClick={() => edits.retry()}
        >
          {t('common.retry', 'Retry')}
        </Button>
      </span>
    </div>
  ) : null
  return (
    <PullRequestLabelPicker
      applied={labels}
      saving={saving}
      boundary={boundary}
      failure={failure}
      loadChoices={() => readHostedReviewLabelCandidates(repo, target)}
      onToggle={(label) => edits.toggle(label)}
    >
      {(trigger, open) => (
        <LabelValues>
          {chips}
          {trigger}
          {open ? null : failure}
        </LabelValues>
      )}
    </PullRequestLabelPicker>
  )
}

function LabelValues(props: React.ComponentProps<'div'>): React.JSX.Element {
  return <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-2 py-0.5" {...props} />
}

/** The Overview tab's Labels row. The pane around it owns the 12px page edge. */
export function PullRequestLabelsRow({
  labels,
  ...loaded
}: PullRequestLabelsRowProps): React.JSX.Element {
  const t = useTranslate()
  const rowLabel = t('auto.components.GitHubItemDialog.217e55d87c', 'Labels')
  const reviewKey = getHostedReviewPropertiesCacheKey(loaded.repo, loaded.target)
  return (
    <div
      role="group"
      aria-label={rowLabel}
      className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3 text-[13px] leading-5"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="flex h-7 items-center justify-center text-muted-foreground">
            <Tag className="size-4" aria-hidden="true" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {rowLabel}
        </TooltipContent>
      </Tooltip>
      {labels.status === 'loading' ? (
        <LabelValues
          role="status"
          aria-label={t('auto.components.LinearItemDrawer.cddd9b04a7', 'Loading labels')}
        >
          {['w-20', 'w-28'].map((width) => (
            <span
              key={width}
              className={`${width} h-6 animate-in rounded-full bg-muted-foreground/20 fade-in-0 fill-mode-backwards delay-150 motion-reduce:animate-none dark:bg-muted-foreground/15`}
            />
          ))}
        </LabelValues>
      ) : labels.status === 'error' ? (
        <LabelValues>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="text-muted-foreground">
                {t('pullRequestSidebar.couldNotLoadLabels', "Couldn't load labels")}
              </span>
            </TooltipTrigger>
            <TooltipContent>{labels.message}</TooltipContent>
          </Tooltip>
          <Button type="button" variant="link-quiet" size="inlineInherit" onClick={loaded.onReload}>
            {t('common.retry', 'Retry')}
          </Button>
        </LabelValues>
      ) : (
        <LoadedLabels key={reviewKey} reviewKey={reviewKey} {...loaded} labels={labels.data} />
      )}
    </div>
  )
}
