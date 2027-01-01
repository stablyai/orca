import { useCallback, useMemo, useRef, useState } from 'react'
import { View, type SectionList } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft, History, MessageSquarePlus, Play, RefreshCw } from 'lucide-react-native'
import { triggerSelection } from '../platform/haptics/haptics'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { useWorkspaceClient } from '../worktree/execution-hosts/use-workspace-client'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { getWorktreeLabel } from '../worktree/row-presentation/worktree-label'
import * as AiVault from '#shared/ai-vault/contracts/ai-vault-types'
import { useMobileAgentHistoryState } from './use-mobile-agent-history-state'
import { useAgentHistoryWorkspaceContext } from './use-agent-history-workspace-context'
import { useRefreshHint } from '../query/refresh-hint'
import { SearchScroll } from '../components/list/SearchScroll'
import {
  buildMobileAgentHistorySections,
  type MobileAgentHistorySection
} from './agent-history-sections'
import { shouldShowMobileCurrentWorktreeBadge } from './agent-history-current-worktree-badge'
import { MobileAgentSessionHistoryList } from './MobileAgentSessionHistoryList'
import { stylesSheet } from './agent-history-styles'
import {
  MobileLoadErrorState,
  MobileNoMatchState,
  MobileStateView
} from '../components/feedback/MobileStateView'
import { RouteOfflineBanner } from '../components/host-connection/RouteOfflineBanner'
import { MobileOfflineState } from '../components/host-connection/MobileOfflineState'
import {
  AgentHistoryInterruptedNotice,
  AgentHistoryResumeNotice,
  AgentHistoryScanNotices,
  agentHistoryInterruptedShown,
  AgentHistoryHandoffNotice
} from './AgentHistoryNotices'
import {
  AGENT_HISTORY_DEFAULT_SORT,
  AgentHistoryBottomBar,
  agentHistoryShowsEveryAgent
} from './AgentHistoryBottomBar'
import { useAgentHistoryRestartOffer } from './use-agent-history-restart-offer'
import { failToast } from '../components/feedback/fail-toast'
import { loadErrorLine } from '../components/feedback/load-error-description'
import { TransientToast } from '../components/feedback/TransientToast'
import { useMobileResumeOperationOwnership } from './use-mobile-resume-operation-ownership'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useAgentHistoryChatDelete, type HistoryMenu } from './use-agent-history-chat-delete'
import { AgentHistoryHandoffDrawer } from './AgentHistoryHandoffSheet'
import { useAgentHistoryHandoff } from './use-agent-history-handoff'
import { latestSessionConversationTurn } from '#shared/ai-vault/session-display/ai-vault-session-display'
import { blockingAiVaultScanIssue } from '#shared/ai-vault/scanning/ai-vault-scan-issue-state'
import { useAgentHistorySessionResume } from './use-agent-history-session-resume'
import { useThemedStyles } from '../theme/themed-styles'
import { LoadedContent } from '../components/motion/LoadedContent'

export type MobileAgentSessionHistoryPanelProps = {
  hostId: string
  worktreeId: string
  name?: string
  /** `handoff`: opened from the workspace menu to pick a session to hand off. */
  origin?: string
}

export function MobileAgentSessionHistoryPanel(props: MobileAgentSessionHistoryPanelProps) {
  return <MobileAgentSessionHistoryPanelContent key={props.hostId} {...props} />
}

function MobileAgentSessionHistoryPanelContent({
  hostId,
  worktreeId,
  name = '',
  origin = ''
}: MobileAgentSessionHistoryPanelProps) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const router = useWorkspaceRouteHandoff()
  const { client, state: connState } = useWorkspaceClient(hostId)
  const claimResumeOwnership = useMobileResumeOperationOwnership(
    hostId,
    worktreeId,
    client,
    connState
  )
  const { worktrees, worktreesLoaded, projectSetups, reloadWorkspaceContext } =
    useAgentHistoryWorkspaceContext(client, connState, hostId, worktreeId)
  const [query, setQuery] = useState('')
  const clearSearch = useCallback(() => setQuery(''), [])
  const list = useRef<SectionList<AiVault.AiVaultSession, MobileAgentHistorySection>>(null)
  const [selectedAgents, setSelectedAgents] = useState<readonly AiVault.AiVaultAgent[] | null>(null)
  const [sessionKind, setSessionKind] = useState<AiVault.AiVaultSessionKind>('all')
  const [sort, setSort] = useState<AiVault.AiVaultSort>(AGENT_HISTORY_DEFAULT_SORT)
  const [searchBarHeight, setSearchBarHeight] = useState(0)
  const insets = useSafeAreaInsets()
  const worktreeLabel = getWorktreeLabel(name, worktreeId, t)
  const pickingHandoff = origin === 'handoff'
  const [menu, setMenu] = useState<HistoryMenu | null>(null)
  const actionSession = menu?.session

  const {
    scope,
    screenState,
    refreshing,
    revalidating,
    activeWorktreePath,
    scopeFilterPaths,
    onSelectScope,
    onChatDeleted,
    onRefresh,
    readAt,
    retry
  } = useMobileAgentHistoryState({
    hostId,
    worktreeId,
    worktrees,
    worktreesLoaded,
    projectSetups,
    reloadWorkspaceContext
  })

  const sessions = screenState.kind === 'ready' ? screenState.sessions : EMPTY_SESSIONS
  // The filter sheet keeps the last loaded sessions' agents while a newly picked scope loads.
  const [sheetSessions, setSheetSessions] = useState(sessions)
  if (screenState.kind === 'ready' && sheetSessions !== sessions) {
    setSheetSessions(sessions)
  }
  const allAgents = useMemo(() => {
    const seen = new Set<AiVault.AiVaultAgent>(AiVault.AI_VAULT_AGENTS)
    const merged: AiVault.AiVaultAgent[] = [...AiVault.AI_VAULT_AGENTS]
    for (const session of [...sheetSessions, ...sessions]) {
      if (!seen.has(session.agent)) {
        seen.add(session.agent)
        merged.push(session.agent)
      }
    }
    return merged
  }, [sheetSessions, sessions])
  const agents = selectedAgents ?? allAgents
  const setAgents = (next: readonly AiVault.AiVaultAgent[]): void =>
    setSelectedAgents(agentHistoryShowsEveryAgent(next, allAgents) ? null : next)
  const issues = screenState.kind === 'ready' ? screenState.issues : EMPTY_ISSUES
  const sections = useMemo(
    () =>
      buildMobileAgentHistorySections(sessions, {
        query,
        agents,
        sessionKind,
        sort,
        scope,
        scopeFilterPaths
      }),
    [sessions, query, agents, sessionKind, sort, scope, scopeFilterPaths]
  )

  const showRefreshLine = useRefreshHint(revalidating)
  const restartOffer = useAgentHistoryRestartOffer(client, connState === 'connected')
  const owner = { hostId, worktreeId, client, connState, worktrees }
  const resume = useAgentHistorySessionResume({ ...owner, origin, claimResumeOwnership })
  const { onResumeSession, resumingSessionId, resumeMessage, setResumeMessage } = resume
  const { showResumeToast: showToast } = resume
  const refresh = useCallback(
    () => onRefresh().catch((failure: unknown) => failToast(showToast, loadErrorLine(failure, t))),
    [onRefresh, showToast, t]
  )
  const handoff = useAgentHistoryHandoff({
    ...owner,
    claimOwnership: claimResumeOwnership,
    isBusy: resume.isBusy,
    setBusySessionId: resume.setBusySessionId,
    showMessage: setResumeMessage,
    showToast
  })
  const deletion = useAgentHistoryChatDelete({
    hostId,
    client,
    connState,
    menu,
    isBusy: resume.isBusy,
    setBusySessionId: resume.setBusySessionId,
    showToast,
    onDeleted: onChatDeleted
  })

  // A failed scan explains the empty list, so it outranks every other notice.
  const scanBlocked = blockingAiVaultScanIssue({ sessions, issues }) !== null

  return (
    <View style={styles.container}>
      <SafeAreaView style={styles.header} edges={['top']}>
        <NavBar
          leading={
            <NavBarButton
              icon={ChevronLeft}
              onPress={() => router.back()}
              accessibilityLabel={t('common.back', 'Back')}
            />
          }
          title={
            pickingHandoff
              ? t('agentHistory.handoff.title', 'Hand off to agent')
              : t('agentHistory.panel.title', 'Agent history')
          }
          subtitle={worktreeLabel}
          // The bar's line is the busy state for a tapped Refresh too.
          refreshing={showRefreshLine || refreshing}
          trailing={
            // The page's list can't be pulled in the WebView, and an empty one has nothing to pull.
            <NavBarButton
              icon={RefreshCw}
              onPress={() => {
                triggerSelection()
                void refresh()
              }}
              disabled={refreshing || connState !== 'connected'}
              accessibilityLabel={t('agentHistory.panel.refreshSessions', 'Refresh agent threads')}
            />
          }
        />
      </SafeAreaView>
      <RouteOfflineBanner hasData={screenState.kind === 'ready'} asOf={readAt} />

      {screenState.kind === 'loading' ? (
        <MobileStateView
          loading
          title={t('agentHistory.panel.loading', 'Loading agent threads…')}
          bottomInset={searchBarHeight}
        />
      ) : screenState.kind === 'unsupported' ? (
        <HostUpdateNotice
          variant="screen"
          feature={t('agentHistory.panel.needsNewerOrca', 'Agent history needs a newer version.')}
        />
      ) : screenState.kind === 'error' && connState !== 'connected' ? (
        <MobileOfflineState bottomInset={searchBarHeight} />
      ) : screenState.kind === 'error' ? (
        <MobileLoadErrorState
          error={screenState.message}
          onRetry={retry}
          bottomInset={searchBarHeight}
        />
      ) : (
        <LoadedContent fill>
          {/* One notice at most: why the list is empty, what just happened, what waits, what the scan found. */}
          <AgentHistoryResumeNotice
            message={scanBlocked ? null : resumeMessage}
            onDismiss={() => setResumeMessage(null)}
          />
          <AgentHistoryHandoffNotice
            notice={scanBlocked || resumeMessage ? null : handoff.notice}
            onDismiss={handoff.dismissNotice}
          />
          {scanBlocked ? (
            <AgentHistoryScanNotices hostId={hostId} sessions={sessions} issues={issues} />
          ) : resumeMessage || handoff.notice ? null : (
            <>
              <AgentHistoryInterruptedNotice offer={restartOffer} />
              {agentHistoryInterruptedShown(restartOffer) ? null : (
                <AgentHistoryScanNotices hostId={hostId} sessions={sessions} issues={issues} />
              )}
            </>
          )}
          {sections.length === 0 && !query ? (
            sessionKind !== 'all' ? (
              <MobileNoMatchState
                onClear={() => setSessionKind('all')}
                clearLabel={t('agentHistory.panel.showAllSessions', 'Show all thread types')}
                bottomInset={searchBarHeight}
              />
            ) : !agentHistoryShowsEveryAgent(agents, allAgents) ? (
              <MobileNoMatchState
                onClear={() => setSelectedAgents(null)}
                clearLabel={t('agentHistory.panel.showAllAgents', 'Show all agents')}
                bottomInset={searchBarHeight}
              />
            ) : (
              <MobileStateView
                icon={History}
                title={t('agentHistory.panel.noSessions', 'No agent threads')}
                bottomInset={searchBarHeight}
              />
            )
          ) : (
            <MobileAgentSessionHistoryList
              sections={sections}
              searching={query.trim() !== ''}
              activeWorktreePath={activeWorktreePath}
              refreshing={refreshing}
              showCurrentWorktreeBadges={shouldShowMobileCurrentWorktreeBadge(scope)}
              resumingSessionId={resumingSessionId}
              onResume={pickingHandoff ? handoff.open : onResumeSession}
              primaryAction={pickingHandoff ? 'handoff' : 'resume'}
              onLongPress={
                pickingHandoff
                  ? undefined
                  : (session) => setMenu({ session, ownership: claimResumeOwnership() })
              }
              onRefresh={refresh}
              bottomPadding={searchBarHeight}
              list={list}
              onClearSearch={clearSearch}
            />
          )}
          <SearchScroll query={query} list={list} />
        </LoadedContent>
      )}
      {/* Outside the states, so a scope picked in its sheet keeps the sheet while that scope loads or fails. */}
      {screenState.kind === 'unsupported' ? null : (
        <AgentHistoryBottomBar
          query={query}
          onQueryChange={setQuery}
          bottomInset={insets.bottom}
          onCoveredHeightChange={setSearchBarHeight}
          sessions={sheetSessions}
          scope={scope}
          agents={agents}
          sessionKind={sessionKind}
          onSessionKindChange={setSessionKind}
          sort={sort}
          onScopeChange={onSelectScope}
          onAgentsChange={setAgents}
          onSortChange={setSort}
        />
      )}
      <TransientToast message={resume.resumeToast} bottomInset={searchBarHeight} />
      <ActionSheetModal
        visible={menu !== null}
        groupDestructive
        title={actionSession?.title}
        // The last thing said, so a long-press shows where the session left off before resuming it.
        {...(actionSession
          ? { message: latestSessionConversationTurn(actionSession)?.text.trim() || undefined }
          : {})}
        onClose={() => setMenu(null)}
        actions={
          actionSession
            ? [
                {
                  id: 'resume',
                  label: t('agentHistory.actions.resume', 'Resume'),
                  icon: Play,
                  onPress: () => void onResumeSession(actionSession)
                },
                {
                  id: 'handoff',
                  label: t('agentHistory.handoff.title', 'Hand off to agent'),
                  icon: MessageSquarePlus,
                  closeBeforePress: true,
                  onPress: () => void handoff.open(actionSession)
                },
                ...(deletion.action ? [deletion.action] : [])
              ]
            : []
        }
      />
      {deletion.confirm ? <ConfirmModal visible {...deletion.confirm} /> : null}
      {handoff.sheet ? <AgentHistoryHandoffDrawer {...handoff.sheet} /> : null}
    </View>
  )
}

const EMPTY_SESSIONS: AiVault.AiVaultSession[] = []
const EMPTY_ISSUES: AiVault.AiVaultScanIssue[] = []
