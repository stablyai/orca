import { useMemo, useState } from 'react'
import { View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft, History, MessageSquarePlus, Play, RefreshCw } from 'lucide-react-native'
import { triggerSelection } from '../platform/haptics/haptics'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { useWorkspaceClient } from '../worktree/execution-hosts/use-workspace-client'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { getWorktreeLabel } from '../worktree/row-presentation/worktree-label'
import * as AiVault from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import { useMobileAgentHistoryState } from './use-mobile-agent-history-state'
import { useMobileAgentHistorySearch } from './use-mobile-agent-history-search'
import { buildMobileAgentHistorySearchSections } from './agent-history-search-sections'
import { HostRouteNoticeBanner } from '../components/host-connection/HostRouteNoticeBanner'
import { useAgentHistoryWorkspaceContext } from './use-agent-history-workspace-context'
import { useRefreshHint } from '../query/refresh-hint'
import { buildMobileAgentHistorySections } from './agent-history-sections'
import { shouldShowMobileCurrentWorktreeBadge } from './agent-history-current-worktree-badge'
import { MobileAgentSessionHistoryList } from './MobileAgentSessionHistoryList'
import { stylesSheet } from './agent-history-styles'
import {
  MobileLoadErrorState,
  MobileNoMatchState,
  MobileOfflineState,
  MobileStateView
} from '../components/feedback/MobileStateView'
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
import { TransientToast } from '../components/feedback/TransientToast'
import { useMobileResumeOperationOwnership } from './use-mobile-resume-operation-ownership'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { AgentHistoryHandoffDrawer } from './AgentHistoryHandoffSheet'
import { useAgentHistoryHandoff } from './use-agent-history-handoff'
import { latestSessionConversationTurn } from '../../../src/shared/ai-vault/session-display/ai-vault-session-display'
import { blockingAiVaultScanIssue } from '../../../src/shared/ai-vault/scanning/ai-vault-scan-issue-state'
import { useAgentHistorySessionResume } from './use-agent-history-session-resume'
import { useThemedStyles } from '../theme/themed-styles'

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
  const { worktrees, worktreesLoaded, projectSetups } = useAgentHistoryWorkspaceContext(
    client,
    connState,
    hostId,
    worktreeId
  )
  const [query, setQuery] = useState('')
  const [agents, setAgents] = useState<readonly AiVault.AiVaultAgent[]>(AiVault.AI_VAULT_AGENTS)
  const [sort, setSort] = useState<AiVault.AiVaultSort>(AGENT_HISTORY_DEFAULT_SORT)
  const [searchBarHeight, setSearchBarHeight] = useState(0)
  const insets = useSafeAreaInsets()
  const worktreeLabel = getWorktreeLabel(name, worktreeId, t)
  const pickingHandoff = origin === 'handoff'
  const [actionSession, setActionSession] = useState<AiVault.AiVaultSession | null>(null)

  const {
    scope,
    screenState,
    refreshing,
    revalidating,
    activeWorktreePath,
    scopeFilterPaths,
    onSelectScope,
    onRefresh,
    retry
  } = useMobileAgentHistoryState({ hostId, worktreeId, worktrees, worktreesLoaded, projectSetups })

  const sessions = screenState.kind === 'ready' ? screenState.sessions : EMPTY_SESSIONS
  // The filter sheet keeps the last loaded sessions' agents while a newly picked scope loads.
  const [sheetSessions, setSheetSessions] = useState(sessions)
  if (screenState.kind === 'ready' && sheetSessions !== sessions) {
    setSheetSessions(sessions)
  }
  const issues = screenState.kind === 'ready' ? screenState.issues : EMPTY_ISSUES
  const { state: search, retry: retrySearch } = useMobileAgentHistorySearch({
    client,
    enabled: screenState.kind === 'ready' && connState === 'connected',
    query,
    scope,
    scopeFilterPaths,
    agents
  })
  const hits = search.kind === 'results' ? search.hits : null
  const sections = useMemo(
    () =>
      hits?.length
        ? buildMobileAgentHistorySearchSections(hits, sessions, sort)
        : buildMobileAgentHistorySections(sessions, {
            query,
            agents,
            sort,
            scope,
            scopeFilterPaths
          }),
    [hits, sessions, query, agents, sort, scope, scopeFilterPaths]
  )

  const showRefreshLine = useRefreshHint(revalidating)
  const restartOffer = useAgentHistoryRestartOffer(client, connState === 'connected')
  const owner = { hostId, worktreeId, client, connState, worktrees }
  const resume = useAgentHistorySessionResume({ ...owner, origin, claimResumeOwnership })
  const { onResumeSession, resumingSessionId, resumeMessage, setResumeMessage } = resume
  const handoff = useAgentHistoryHandoff({
    ...owner,
    claimOwnership: claimResumeOwnership,
    isBusy: resume.isBusy,
    setBusySessionId: resume.setBusySessionId,
    showMessage: setResumeMessage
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
                if (query.trim()) {
                  retrySearch()
                } else {
                  void onRefresh()
                }
              }}
              disabled={refreshing || connState !== 'connected'}
              accessibilityLabel={t('agentHistory.panel.refreshSessions', 'Refresh agent sessions')}
            />
          }
        />
      </SafeAreaView>

      {screenState.kind === 'loading' ? (
        <MobileStateView
          loading
          title={t('agentHistory.panel.loading', 'Loading agent sessions…')}
          bottomInset={searchBarHeight}
        />
      ) : screenState.kind === 'unsupported' ? (
        <HostUpdateNotice
          variant="screen"
          feature={t('agentHistory.panel.needsNewerOrca', 'Agent history needs a newer version.')}
        />
      ) : screenState.kind === 'error' && connState !== 'connected' ? (
        <MobileOfflineState onReconnect={retry} bottomInset={searchBarHeight} />
      ) : screenState.kind === 'error' ? (
        <MobileLoadErrorState
          error={screenState.message}
          onRetry={retry}
          bottomInset={searchBarHeight}
        />
      ) : (
        <>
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
          {search.kind === 'fallback' ? (
            <HostRouteNoticeBanner
              message={t(
                'agentHistory.panel.previewSearchOnly',
                'Searching recent session titles and previews. Full transcript search is unavailable.'
              )}
            />
          ) : search.kind === 'results' && search.hasMore ? (
            <HostRouteNoticeBanner
              message={t(
                'agentHistory.panel.refineTranscriptSearch',
                'There are more matches. Refine your search to narrow the results.'
              )}
            />
          ) : null}
          {search.kind === 'loading' ? (
            <MobileStateView
              loading
              title={t('agentHistory.panel.searchingTranscripts', 'Searching transcripts…')}
              bottomInset={searchBarHeight}
            />
          ) : search.kind === 'error' ? (
            <MobileLoadErrorState
              error={t('agentHistory.panel.transcriptSearchFailed', 'Unable to search transcripts')}
              onRetry={retrySearch}
              bottomInset={searchBarHeight}
            />
          ) : sections.length === 0 ? (
            query ? (
              <MobileNoMatchState
                message={t('agentHistory.panel.noSearchResults', 'No sessions match your search.')}
                onClear={() => setQuery('')}
                bottomInset={searchBarHeight}
              />
            ) : !agentHistoryShowsEveryAgent(agents) ? (
              <MobileNoMatchState
                onClear={() => setAgents(AiVault.AI_VAULT_AGENTS)}
                clearLabel={t('agentHistory.panel.showAllAgents', 'Show all agents')}
                bottomInset={searchBarHeight}
              />
            ) : (
              <MobileStateView
                icon={History}
                title={t('agentHistory.panel.noSessions', 'No agent sessions')}
                bottomInset={searchBarHeight}
              />
            )
          ) : (
            <MobileAgentSessionHistoryList
              sections={sections}
              activeWorktreePath={activeWorktreePath}
              refreshing={refreshing}
              showCurrentWorktreeBadges={shouldShowMobileCurrentWorktreeBadge(scope)}
              resumingSessionId={resumingSessionId}
              onResume={pickingHandoff ? handoff.open : onResumeSession}
              primaryAction={pickingHandoff ? 'handoff' : 'resume'}
              onLongPress={pickingHandoff ? undefined : setActionSession}
              onRefresh={query.trim() ? async () => retrySearch() : onRefresh}
              bottomPadding={searchBarHeight}
            />
          )}
        </>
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
          sort={sort}
          onScopeChange={onSelectScope}
          onAgentsChange={setAgents}
          onSortChange={setSort}
        />
      )}
      <TransientToast message={resume.resumeToast} bottomInset={searchBarHeight} />
      <ActionSheetModal
        visible={actionSession !== null}
        title={actionSession?.title}
        // The last thing said, so a long-press shows where the session left off before resuming it.
        {...(actionSession
          ? { message: latestSessionConversationTurn(actionSession)?.text.trim() || undefined }
          : {})}
        onClose={() => setActionSession(null)}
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
                }
              ]
            : []
        }
      />
      {handoff.sheet ? <AgentHistoryHandoffDrawer {...handoff.sheet} /> : null}
    </View>
  )
}

const EMPTY_SESSIONS: AiVault.AiVaultSession[] = []
const EMPTY_ISSUES: AiVault.AiVaultScanIssue[] = []
