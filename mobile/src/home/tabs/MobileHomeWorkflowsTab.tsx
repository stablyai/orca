import { Workflow } from 'lucide-react-native'
import { useCallback, useEffect, useState } from 'react'
import { Animated as ScrollAnimated, BackHandler, RefreshControl, View } from 'react-native'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useNow } from '../../hooks/use-now'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { MobilePalette } from '../../theme/mobile-theme'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import type { HomeWorkflowRun, HomeWorkflowRuns } from '../../workflows/use-home-workflow-runs'
import {
  workflowStatusColor,
  workflowStatusLabel,
  workspaceName
} from '../../workflows/workflow-run-presentation'
import { homeSectionStylesSheet } from '../more/home-section-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { HomeWorkflowRunDetail } from '../more/HomeWorkflowRunDetail'
import {
  HomeTabBackContext,
  MobileHomeTabHeader,
  useMobileHomeTabTitle
} from './MobileHomeTabHeader'

const RECENT_LIMIT = 10

/** The desktop Workflows runs, across every connected computer: «Your turn» first, then running, then recent. */
export function MobileHomeWorkflowsTab(props: {
  active: boolean
  runs: HomeWorkflowRuns
  hosts: readonly HostProfile[]
  connectedCount: number
  bottomInset: number
  clientOf: (hostId: string) => RpcClient | null
}) {
  const [opened, setOpened] = useState<{ hostId: string; runId: string } | null>(null)
  const close = useCallback(() => setOpened(null), [])
  // Android Back leaves a run for the list before it leaves the tab.
  useEffect(() => {
    if (!opened || !props.active) {
      return undefined
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      close()
      return true
    })
    return () => subscription.remove()
  }, [close, opened, props.active])
  const client = opened ? props.clientOf(opened.hostId) : null
  if (opened && client) {
    return (
      <HomeTabBackContext value={close}>
        <HomeWorkflowRunDetail
          key={`${opened.hostId}:${opened.runId}`}
          client={client}
          hostId={opened.hostId}
          runId={opened.runId}
          active={props.active}
          bottomInset={props.bottomInset}
        />
      </HomeTabBackContext>
    )
  }
  return <WorkflowRunList {...props} onOpen={setOpened} />
}

function WorkflowRunList(props: {
  active: boolean
  runs: HomeWorkflowRuns
  hosts: readonly HostProfile[]
  connectedCount: number
  bottomInset: number
  onOpen: (run: { hostId: string; runId: string }) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(homeSectionStylesSheet)
  const colors = useMobileColors()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const tabTitle = useMobileHomeTabTitle()
  const title = t('home.tabs.workflows', 'Workflows')
  const now = useNow(60_000, props.active)
  const [refreshing, setRefreshing] = useState(false)
  const { runs } = props
  const running = runs.runs.filter((run) => run.status === 'running' && run.pendingCount === 0)
  const recent = runs.runs
    .filter((run) => run.status !== 'running' && run.status !== 'waiting')
    .slice(0, RECENT_LIMIT)
  const refresh = () => {
    setRefreshing(true)
    void runs.refetch().finally(() => setRefreshing(false))
  }
  const section = (heading: string, list: readonly HomeWorkflowRun[], first: boolean) =>
    list.length === 0 ? null : (
      <>
        <MobileHomeSectionHeading title={heading} count={list.length} first={first} />
        <ListGroup>
          {list.map((run) => (
            <WorkflowRunRow
              key={`${run.hostId}:${run.id}`}
              run={run}
              host={props.hosts.find((host) => host.id === run.hostId) ?? null}
              multipleHosts={props.connectedCount > 1}
              now={now}
              colors={colors}
              onOpen={props.onOpen}
            />
          ))}
        </ListGroup>
      </>
    )
  const empty =
    props.connectedCount === 0 ? (
      <MobileStateView
        icon={Workflow}
        title={t('home.workflows.emptyTitle', 'Workflows')}
        message={t('home.workflows.connect', 'Connect a computer to follow its workflow runs.')}
      />
    ) : !runs.loaded ? (
      <MobileStateView loading title={t('home.workflows.loading', 'Loading runs…')} />
    ) : runs.runs.length === 0 ? (
      <MobileStateView
        icon={Workflow}
        title={
          runs.outdatedHostIds.length > 0
            ? t('home.workflows.needsUpdate', 'Workflows need a newer Topo')
            : t('home.workflows.none', 'No runs yet')
        }
        message={
          runs.outdatedHostIds.length > 0
            ? t(
                'home.workflows.needsUpdateMessage',
                'Update Topo on your computer to follow its workflows here.'
              )
            : t(
                'home.workflows.noneMessage',
                'Start a workflow on your computer; its steps and your turns show here.'
              )
        }
      />
    ) : null
  return (
    <>
      <MobileHomeTabHeader title={title} tabTitle={tabTitle} />
      <ScrollAnimated.ScrollView
        {...tabTitle.scrollProps}
        contentContainerStyle={[
          { paddingBottom: props.bottomInset },
          isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refresh}
            tintColor={colors.textSecondary}
            colors={[colors.textSecondary]}
          />
        }
      >
        <View style={styles.content}>
          {empty ?? (
            <>
              {section(t('home.workflows.yourTurn', 'Your turn'), runs.waiting, true)}
              {section(t('home.workflows.running', 'Running'), running, runs.waiting.length === 0)}
              {section(
                t('home.workflows.recent', 'Recent'),
                recent,
                runs.waiting.length === 0 && running.length === 0
              )}
            </>
          )}
        </View>
      </ScrollAnimated.ScrollView>
    </>
  )
}

function WorkflowRunRow(props: {
  run: HomeWorkflowRun
  host: HostProfile | null
  multipleHosts: boolean
  now: number
  colors: MobilePalette
  onOpen: (run: { hostId: string; runId: string }) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(homeSectionStylesSheet)
  const hostTitle = useHostDisplay(props.host).title
  const { run } = props
  const subtitle = [
    workspaceName(run.worktreeId),
    props.multipleHosts ? hostTitle : null,
    workflowStatusLabel(run.status, run.pendingCount, t),
    formatTimeAgo(run.updatedAt, props.now, t)
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <ListRow
      title={run.flowName || t('home.workflows.untitled', 'Workflow')}
      subtitle={subtitle}
      leading={
        <View
          style={[
            styles.dot,
            { backgroundColor: workflowStatusColor(run.status, run.pendingCount, props.colors) }
          ]}
        />
      }
      navigates
      onPress={() => props.onOpen({ hostId: run.hostId, runId: run.id })}
    />
  )
}
