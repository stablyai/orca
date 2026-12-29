import type React from 'react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { ReviewIcon } from '@/components/github/review-status-icon'
import { RepoMarkView } from '@/components/repo/RepoMark'
import { Badge } from '@/components/ui/badge'
import { TruncatedSidebarLabel } from '@/components/ui/truncated-sidebar-label'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  WORKTREE_CARD_STYLES,
  type WorktreeCardStyle
} from '@/store/appearance/worktree-card-style'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type {
  WorkspaceCardFacts,
  WorkspaceCardStyle
} from '../../../../../../shared/workspace-cards/workspace-card-facts'
import { DEFAULT_WORKSPACE_STATUS_ID } from '#shared/workspace/status/workspace-statuses'
import { AgentMarkIcon } from '../activity/AgentMarkIcon'
import { WorktreeCardSlot } from '../slots/WorktreeCardSlot'
import { WorkspaceStatusLabel } from '../../workspace-status/presentation/WorkspaceStatusLabel'
import StatusIndicator from '../surface/StatusIndicator'
import {
  getWorktreeCardFrameGeometry,
  WORKTREE_CARD_SURFACE_CLASS_NAME
} from '../surface/worktree-card-frame-geometry'
import { workspaceCardShowOptions } from './build-workspace-card-facts'
import { WORKSPACE_CARD_ELEMENTS } from './card-element-registry'
import { CARD_PRIMITIVES } from './card-primitives'
import {
  cardElement,
  compileCardTemplate,
  type CardElementRegistry,
  type CardInlineElement,
  type CompiledCardTemplate
} from './card-template-compiler'
import { DEFAULT_WORKSPACE_CARD_TEMPLATE } from './default-workspace-card'

const FOUR_MINUTES_MS = 4 * 60_000
const REVIEW = { provider: 'github', state: 'open', status: 'success' } as const
const PROJECT = 'storefront'
const BRANCH = 'fix-checkout-total'
const AGENT = 'claude'
// A blank label shows the shipped, translated name.
const STATUS = { id: DEFAULT_WORKSPACE_STATUS_ID, label: '' }

type SampleCard = {
  newStyle: boolean
  foldsAgents: boolean
  title: string
  agentState: string
  agentMessage: string
}

const time = <WorktreeCardSlot signal={{ kind: 'time', at: 0 }} now={FOUR_MINUTES_MS} />
const branch = <TruncatedSidebarLabel text={BRANCH} variant="meta" tooltipEnabled={false} />

/** The parts a sample card shows; the real ones read live workspaces and look up reviews. */
const SAMPLE_PARTS: Readonly<Record<string, CardInlineElement<SampleCard>['render']>> = {
  DetailsHover: (_props, children) => children,
  Title: (_props, _children, { title }) => (
    <span className="block min-w-0 truncate text-[13px] leading-5 text-foreground">{title}</span>
  ),
  TitleStatus: () => time,
  StatusLane: (_props, _children, { newStyle }) =>
    newStyle ? (
      <span className="mr-1 flex size-5 shrink-0 items-center justify-center">
        <ReviewIcon review={REVIEW} variant="generic" className="size-[13px] translate-x-px" />
      </span>
    ) : (
      <span className="shrink-0 pt-[2px]">
        <span className="flex size-4 items-center justify-center">
          <StatusIndicator status="done" showTooltip={false} />
        </span>
      </span>
    ),
  RepoChip: () => (
    <RepoMarkView
      appearance={{ icon: { type: 'letters', text: 'ST' }, color: 'var(--muted-foreground)' }}
    />
  ),
  ProjectNameBadge: () => <Badge variant="projectName">{PROJECT}</Badge>,
  WorkspaceStatus: () => <WorkspaceStatusLabel status={STATUS} />,
  Branch: () => branch,
  IdentityLabel: () => branch,
  Indicators: () => <ReviewIcon review={REVIEW} className="size-3.5" />,
  TitlePrSlot: ({ flushEnd }) => (
    <span
      className={cn(
        'flex size-6 shrink-0 items-center justify-center',
        flushEnd === true && '-mr-1.5'
      )}
    >
      <ReviewIcon review={REVIEW} className="size-3.5" />
    </span>
  ),
  AgentMarkStack: () => (
    <span className="flex h-4 w-3.5 items-center justify-center">
      <AgentMarkIcon agentType={AGENT} active={false} />
    </span>
  ),
  Agents: ({ tight }, _children, { foldsAgents, agentState, agentMessage }) =>
    foldsAgents ? null : (
      <div
        className={cn(
          'flex h-6 items-center gap-1 px-1 text-[11px] leading-none text-muted-foreground',
          tight === true && '-mt-1'
        )}
      >
        <AgentStateDot state="done" size="sm" title={null} />
        <AgentTypeIcon agentType={AGENT} size={13} />
        <span className="min-w-0 flex-1 truncate">
          <span className="text-foreground/80">{agentState}</span> - {agentMessage}
        </span>
        {time}
      </div>
    )
}

let compiledSample: CompiledCardTemplate<SampleCard> | undefined

/** Today's card template, with sample parts in place of the live ones. */
function sampleTemplate(): CompiledCardTemplate<SampleCard> {
  if (!compiledSample) {
    const parts = Object.entries(WORKSPACE_CARD_ELEMENTS).map(([name, element]) => [
      name,
      cardElement<SampleCard>(element.props, SAMPLE_PARTS[name] ?? (() => null))
    ])
    const registry: CardElementRegistry<SampleCard> = {
      ...Object.fromEntries(parts),
      ...CARD_PRIMITIVES
    }
    compiledSample = compileCardTemplate(DEFAULT_WORKSPACE_CARD_TEMPLATE, registry)
  }
  return compiledSample
}

function sampleFacts(
  title: string,
  hideRepoBadge: boolean,
  options: WorkspaceCardFacts['options']
): WorkspaceCardFacts {
  return {
    ws: {
      id: 'sample',
      name: BRANCH,
      title,
      kind: 'git',
      path: '',
      branch: BRANCH,
      identity: BRANCH,
      workspaceStatus: STATUS.id,
      isMain: false,
      isSparse: false,
      detachedHead: false,
      isPinned: false,
      isUnread: false,
      isDeleting: false,
      isRenaming: false,
      hasRenameError: false,
      removalError: null,
      comment: ''
    },
    repo: { id: 'sample', name: PROJECT, ssh: false },
    host: { kind: 'local', contextLabel: null, runtimeDisconnected: false },
    git: { conflictOperation: null, remoteBranchConflict: null, cacheTimerActive: false },
    review: { ...REVIEW, number: 1, title, url: null },
    checks: { total: 1, passing: 1, failing: 0, pending: 0 },
    links: { count: 0, issue: false, linearIssue: false, jiraIssue: false },
    provenance: { automation: false, cli: false, bot: false },
    ports: { count: 0 },
    agents: { count: 1 },
    lineage: { childCount: 0, collapsed: false, toggleable: false },
    place: {
      isActive: true,
      inPinnedSection: false,
      hideRepoBadge,
      showProjectName: false,
      showProjectNameBadge: !hideRepoBadge,
      affiliateList: false,
      deleteQuickAction: false,
      compactLine: false,
      lineHostLabel: null
    },
    options,
    env: { projectGroups: false }
  }
}

const TEMPLATE_STYLE = { v1: 'new', v2: 'v2' } as const

/** A made-up workspace card in `style`. Every style is laid out, so switching keeps the height. */
export function WorktreeCardStyleSample({
  style,
  settings
}: {
  style: WorktreeCardStyle
  settings: GlobalSettings
}): React.JSX.Element {
  const t = useTranslate()
  const show = workspaceCardShowOptions(useAppStoreKey('worktreeCardProperties'))
  const agentRows = useAppStoreKey('agentActivityDisplayMode')
  const groupedByProject = useAppStoreKey('groupBy') === 'repo'
  const title = t('settings.appearance.worktreeCardStyle.sampleTitle', 'Fix checkout total')
  const agentMessage = t(
    'settings.appearance.worktreeCardStyle.sampleAgentMessage',
    'Totals now include tax'
  )
  const cardStyle = (candidate: WorktreeCardStyle): WorkspaceCardStyle =>
    candidate === 'classic'
      ? settings.compactWorktreeCards
        ? 'compact'
        : 'classic'
      : TEMPLATE_STYLE[candidate]

  return (
    <div inert className="grid items-center">
      {WORKTREE_CARD_STYLES.map((candidate) => {
        const newStyle = candidate !== 'classic'
        const { content, frame } = sampleTemplate().render(
          sampleFacts(title, groupedByProject, {
            style: cardStyle(candidate),
            show,
            detailsRow: candidate === 'v2' || settings.worktreeCardDetailsRow !== false,
            projectBadge: settings.worktreeCardProjectBadge !== false,
            projectName: settings.worktreeCardProjectName !== false,
            agentRows
          }),
          {
            newStyle,
            // Minimal folds compact agent rows behind the icon on line 2.
            foldsAgents: candidate === 'v2' && agentRows === 'compact',
            title,
            agentState: agentStateLabel('done', t),
            agentMessage
          }
        )
        return (
          <div
            key={candidate}
            data-worktree-card-style-sample={candidate}
            className={cn(
              WORKTREE_CARD_SURFACE_CLASS_NAME,
              'col-start-1 row-start-1 min-w-0',
              frame.singleLine ? 'py-2' : candidate === 'v2' ? 'py-1.5' : 'pt-1.25 pb-1.5',
              candidate === 'v2' && 'pr-2',
              candidate !== style && 'invisible'
            )}
            data-worktree-card-surface=""
            data-worktree-card-v2={candidate === 'v2' ? '' : undefined}
            data-worktree-card-active="primary"
            style={
              getWorktreeCardFrameGeometry({
                flushSurface: true,
                contentIndent: 0,
                statusLane: frame.statusLane,
                newCardStyle: newStyle
              }).cardStyle
            }
          >
            {content}
          </div>
        )
      })}
    </div>
  )
}
