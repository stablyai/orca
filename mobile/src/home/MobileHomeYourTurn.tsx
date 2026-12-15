import { memo } from 'react'
import { View } from 'react-native'
import type { AgentListRow } from '../agents/agent-list-rows'
import { MobileAgentListRows, type AgentListRowHandlers } from '../agents/MobileAgentListRows'
import { ListRow } from '../components/list/ListGroup'
import type { HostProfile } from '../host-catalog/host-profile'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { HomeWorkflowRun } from '../workflows/use-home-workflow-runs'
import {
  workflowStatusColor,
  workflowStatusLabel,
  workspaceName
} from '../workflows/workflow-run-presentation'
import { areStructurallyEqual } from '../worktree/catalog/structural-equality'
import { homeListStylesSheet } from './home-list-styles'
import { homeSectionStylesSheet } from './more/home-section-styles'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'

// Enough to act on from Activity; the Workflows and Workspaces tabs list the rest.
const RUNS_SHOWN = 3
const AGENTS_SHOWN = 5

export const isWorkflowRunAsking = (run: HomeWorkflowRun): boolean =>
  run.status === 'waiting' || run.pendingCount > 0

/** Activity's «Your turn»: workflow runs and agents waiting on the user, across computers. */
export const MobileHomeYourTurn = memo(function MobileHomeYourTurn(props: {
  /** Runs at «Your turn», newest first. */
  asks: readonly HomeWorkflowRun[]
  /** Agents needing the user, in Home's order. */
  agents: readonly AgentListRow[]
  /** Paired computers in Home's order; with more than one, each row names its own. */
  hosts: readonly HostProfile[]
  now: number
  handlers: AgentListRowHandlers
  onOpenWorkflows: () => void
  onSeeAllAgents: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const listStyles = useThemedStyles(homeListStylesSheet)
  const dotStyles = useThemedStyles(homeSectionStylesSheet)
  const several = props.hosts.length > 1
  const hostName = new Map(props.hosts.map((host) => [host.id, host.name]))
  const runs = props.asks.slice(0, RUNS_SHOWN)
  const agents = props.agents.slice(0, AGENTS_SHOWN)
  const more =
    props.asks.length > runs.length
      ? { label: t('home.workflows.open', 'Open Workflows'), onPress: props.onOpenWorkflows }
      : props.agents.length > agents.length
        ? { label: t('home.activeAgents.seeAll', 'See all agents'), onPress: props.onSeeAllAgents }
        : undefined
  return (
    <>
      <MobileHomeSectionHeading
        title={t('home.workflows.yourTurn', 'Your turn')}
        count={props.asks.length + props.agents.length}
        aside={more?.label}
        onAsidePress={more?.onPress}
        first
      />
      <View style={listStyles.group}>
        {runs.map((run, index) => (
          <View key={`${run.hostId}:${run.id}`}>
            {index > 0 ? <View style={listStyles.separator} /> : null}
            <ListRow
              title={run.flowName || t('home.workflows.untitled', 'Workflow')}
              subtitle={[
                run.worktreeId ? workspaceName(run.worktreeId) : null,
                workflowStatusLabel(run.status, run.pendingCount, t),
                several ? hostName.get(run.hostId) : null
              ]
                .filter(Boolean)
                .join(' · ')}
              leading={
                <View
                  style={[
                    dotStyles.dot,
                    { backgroundColor: workflowStatusColor(run.status, run.pendingCount, colors) }
                  ]}
                />
              }
              emphasis="content"
              navigates
              onPress={props.onOpenWorkflows}
            />
          </View>
        ))}
        {agents.length > 0 ? (
          <>
            {runs.length > 0 ? <View style={listStyles.separator} /> : null}
            <MobileAgentListRows
              rows={agents}
              footer="workspace"
              nameDesktop={several}
              hosts={props.hosts}
              handlers={props.handlers}
              staleStateEmpty
            />
          </>
        ) : null}
      </View>
    </>
  )
}, areStructurallyEqual)
