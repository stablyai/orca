import { Tag } from 'lucide-react'
import { GitHubLabelChip } from '@/components/github/github-label-chip'
import { useTranslate } from '@/i18n/use-translate'
import { readHostedReviewLabelCandidates } from '@/runtime/source-control/reviews/hosted-review-properties-client'
import type { Repo } from '#shared/repository/repo-types'
import type {
  HostedReviewLabel,
  HostedReviewPropertiesParams
} from '#shared/rpc-contract/source-control/hosted-review-params'
import {
  gitLabLabelRules,
  hasGitLabScopeConflict,
  labelRules
} from '../review-data/pull-request-label-edits'
import type { SidebarDetailState } from '../review-data/pull-request-sidebar-detail-state'
import {
  announceSavedLabels,
  updateHostedReviewLabels
} from '../review-data/update-hosted-review-labels'
import { PullRequestPropertyRow } from './pull-request-property-row'

type PullRequestLabelsRowProps = {
  /** Names the host, account and exact review. */
  reviewKey: string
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

/** The Overview tab's Labels row. */
export function PullRequestLabelsRow({
  repo,
  target,
  labels,
  setLabels,
  onReload,
  ...row
}: PullRequestLabelsRowProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <PullRequestPropertyRow
      {...row}
      icon={Tag}
      label={t('auto.components.GitHubItemDialog.217e55d87c', 'Labels')}
      state={labels}
      skeletons={['h-6 w-20', 'h-6 w-28']}
      provider={target.provider}
      kind={{
        copy: {
          edit: t('auto.components.GitHubItemDialog.4ba0132f37', 'Edit labels'),
          search: t('pullRequestSidebar.searchLabels', 'Search labels'),
          loading: t('auto.components.LinearItemDrawer.cddd9b04a7', 'Loading labels'),
          loadFailed: t('pullRequestSidebar.couldNotLoadLabels', "Couldn't load labels"),
          saveFailed: t('pullRequestSidebar.couldNotUpdateLabels', "Couldn't update labels"),
          none: t('auto.components.github.PRFilterSections.de26e2eb06', 'No labels')
        },
        describe: ({ name }) => ({ key: name, name })
      }}
      rules={target.provider === 'gitlab' ? gitLabLabelRules : labelRules}
      renderValue={(label) => <LabelChip key={label.name} {...label} />}
      loadChoices={async () => ({ items: await readHostedReviewLabelCandidates(repo, target) })}
      save={(changes) => updateHostedReviewLabels(repo, target, changes)}
      onSaved={(saved) => {
        setLabels(saved)
        announceSavedLabels(repo, target)
        // Some GitLab plans keep one label per scope, so only GitLab knows which one stayed.
        if (target.provider === 'gitlab' && hasGitLabScopeConflict(saved)) {
          onReload()
        }
      }}
      onReload={onReload}
    />
  )
}
