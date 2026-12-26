import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import { memo } from 'react'
import { shallow } from '@/store/shallow'
import { isAntigravityReferenceSession } from '../../../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import type {
  AiVaultScope,
  AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultResumeStartup } from '../../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { cn } from '@/lib/class-names'
import { VaultGroupHeader } from '../panel/AiVaultPanelControls'
import { VaultSessionRow } from './AiVaultSessionRow'
import type { AiVaultListRow } from './ai-vault-virtual-rows'
import type { AiVaultOriginalPaneTarget } from '../session-actions/ai-vault-original-pane'
import {
  aiVaultSessionResumeLabel,
  aiVaultSessionRowResumeGating,
  type AiVaultSessionResumeActions,
  type AiVaultSessionResumeState
} from '@/lib/agent-session/resume/history/ai-vault-session-resume'
import { isAiVaultSessionInCurrentWorktree } from '@/lib/agent-session/resume/history/ai-vault-session-worktree-affordances'
import {
  canJumpToAiVaultSessionWorktree,
  type AiVaultSessionWorktreeInfo
} from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import {
  canOpenAiVaultSessionLogInOrca,
  canUseLocalAiVaultSessionPathActions
} from '@/lib/agent-session/history/ai-vault-session-path-actions'
import { canContinueAiVaultSessionInNewSession } from '../../../../../../shared/ai-vault/resume/ai-vault-session-continuation'
import { resolveAiVaultSessionRowChatActions } from '../session-actions/ai-vault-session-chat-action'
import type { AiVaultResumeInChatEligibility } from '../session-actions/ai-vault-session-resume-in-chat'
import type { AiVaultSearchHit } from '../../../../../../shared/ai-vault/search/ai-vault-search-types'
import {
  canResumeAiVaultSearchHit,
  hasAiVaultSearchHitPath
} from '../search/ai-vault-search-session'
import { useTranslate } from '@/i18n/use-translate'

export type { AiVaultListRow }

type AiVaultVirtualRowProps = {
  row: AiVaultListRow | undefined
  index: number
  start: number
  activeStickyHeader: boolean
  stickyTrackHeight?: number
  measureElement: (node: Element | null) => void
  groupCollapsed: boolean
  detailsExpanded: boolean
  vaultScope: AiVaultScope
  buildResumeStartup: (session: AiVaultSession, worktreeId?: string | null) => AiVaultResumeStartup
  getOriginalPaneTarget: (session: AiVaultSession) => AiVaultOriginalPaneTarget | null
  isStructuredSessionOpen: (session: AiVaultSession) => boolean
  getSessionLiveState: (session: AiVaultSession) => AgentDotState | null
  getWorktreeInfo: (session: AiVaultSession) => AiVaultSessionWorktreeInfo | null
  getSessionResumeState: (session: AiVaultSession) => AiVaultSessionResumeState
  getSessionResumeActions: (session: AiVaultSession) => AiVaultSessionResumeActions
  getSessionResumeInChat: (session: AiVaultSession) => AiVaultResumeInChatEligibility
  onToggleGroup: (key: string) => void
  onToggleSessionDetails: (sessionId: string) => void
  onJumpToOriginalPane: (session: AiVaultSession) => void
  onJumpToWorktree: (worktreeId: string) => void
  onResume: (session: AiVaultSession, worktreeId: string) => void
  onContinueInNewSession: (session: AiVaultSession, worktreeId: string) => void
  onResumeInNewChat: (session: AiVaultSession, worktreeId: string) => void
  onResumeInNewCli: (session: AiVaultSession, worktreeId: string) => void
  onCopyResume: (session: AiVaultSession, worktreeId?: string | null) => void
  onCopyId: (session: AiVaultSession) => void
  onCopyPath: (session: AiVaultSession) => void
  onOpenLog: (session: AiVaultSession) => void
  onRevealLog: (session: AiVaultSession) => void
  onOpenCwd: (session: AiVaultSession) => void
  onRevealArtifacts: (session: AiVaultSession) => void
  onRequestDelete: (session: AiVaultSession) => void
  searchHit?: AiVaultSearchHit
  sourceHostLabel?: string
  /** Set only where rows are keyboard-selectable. */
  selected?: boolean
  onSelect?: (index: number) => void
  /** Set in `/resume`'s picker; see VaultSessionRow's `onPick`. */
  onPickSession?: (session: AiVaultSession) => void
}

// Why: the list rebuilds every row wrapper when its groups change, so compare the session it holds.
function sameRowProps(previous: AiVaultVirtualRowProps, next: AiVaultVirtualRowProps): boolean {
  const { row: a, ...previousRest } = previous
  const { row: b, ...nextRest } = next
  const sameRow = a?.type === 'session' && b?.type === 'session' ? a.session === b.session : a === b
  return sameRow && shallow(previousRest, nextRest)
}

export const AiVaultVirtualRow = memo(function AiVaultVirtualRow({
  row,
  index,
  start,
  activeStickyHeader,
  stickyTrackHeight,
  measureElement,
  groupCollapsed,
  detailsExpanded,
  vaultScope,
  buildResumeStartup,
  getOriginalPaneTarget,
  isStructuredSessionOpen,
  getSessionLiveState,
  getWorktreeInfo,
  getSessionResumeState,
  getSessionResumeActions,
  getSessionResumeInChat,
  onToggleGroup,
  onToggleSessionDetails,
  onJumpToOriginalPane,
  onJumpToWorktree,
  onResume,
  onContinueInNewSession,
  onResumeInNewChat,
  onResumeInNewCli,
  onCopyResume,
  onCopyId,
  onCopyPath,
  onOpenLog,
  onRevealLog,
  onOpenCwd,
  onRevealArtifacts,
  onRequestDelete,
  searchHit,
  sourceHostLabel,
  selected,
  onSelect,
  onPickSession
}: AiVaultVirtualRowProps): React.JSX.Element | null {
  const t = useTranslate()
  if (!row) {
    return null
  }
  if (row.type === 'group') {
    const pinnedTrack = activeStickyHeader && stickyTrackHeight !== undefined
    return (
      <div
        className={cn('absolute left-0 w-full', pinnedTrack ? 'pointer-events-none z-10' : 'top-0')}
        style={
          pinnedTrack
            ? { top: start, height: stickyTrackHeight }
            : { transform: `translateY(${start}px)` }
        }
      >
        <div
          ref={measureElement}
          data-index={index}
          className={cn('w-full', pinnedTrack && 'sticky top-0 pointer-events-auto bg-sidebar')}
        >
          <VaultGroupHeader
            group={row.group}
            collapsed={groupCollapsed}
            onToggle={() => onToggleGroup(row.group.key)}
          />
        </div>
      </div>
    )
  }

  const originalPaneTarget = getOriginalPaneTarget(row.session)
  const structuredSessionOpen = isStructuredSessionOpen(row.session)
  const worktreeInfo = getWorktreeInfo(row.session)
  // Do not offer Jump for a session already in the on-screen workspace, or one no single workspace owns.
  const showJumpToWorktree =
    !isAiVaultSessionInCurrentWorktree(worktreeInfo) && !worktreeInfo?.tiedWorktreeIds
  const worktreeJumpId =
    showJumpToWorktree && canJumpToAiVaultSessionWorktree(worktreeInfo)
      ? worktreeInfo?.worktreeId
      : null
  const resumeState = getSessionResumeState(row.session)
  const resumeActions = getSessionResumeActions(row.session)
  const resumeInChat = getSessionResumeInChat(row.session)
  const continuationWorktreeId = canContinueAiVaultSessionInNewSession(
    row.session,
    resumeState?.worktreeId
  )
    ? resumeState?.worktreeId
    : null
  // Zero-turn transcripts cannot resume meaningful conversation content.
  const resumeGating = aiVaultSessionRowResumeGating(row.session, resumeState)
  const resumeLabel = resumeState ? aiVaultSessionResumeLabel(resumeState, t) : ''
  const {
    canJumpToOriginalPane,
    resumeDisabled,
    resumeWorktreeId,
    resumeInNewChatWorkspaceId,
    resumeInNewCliWorktreeId
  } = resolveAiVaultSessionRowChatActions({
    session: row.session,
    originalPaneTarget,
    structuredSessionOpen,
    resumeState,
    resumeInChat,
    searchHit
  })
  const canOpenLocalSessionPaths = canUseLocalAiVaultSessionPathActions(row.session.executionHostId)
  // File viewing needs a conversation resource; Reveal/CWD retain their own path semantics.
  const canOpenLogInOrca = canOpenAiVaultSessionLogInOrca(row.session)
  const searchResumeAllowed = searchHit ? canResumeAiVaultSearchHit(searchHit) : true
  const searchPathAllowed = searchHit ? hasAiVaultSearchHitPath(searchHit) : true
  const usesLegacyResumeCommand = !row.session.structuredSession
  const canBuildResumeStartup =
    searchResumeAllowed &&
    usesLegacyResumeCommand &&
    (!isAntigravityReferenceSession(row.session) || !resumeGating.resumeDisabled)
  const resumeStartup = canBuildResumeStartup
    ? buildResumeStartup(row.session, resumeState?.worktreeId)
    : { command: '' }
  const visibleResumeActions =
    searchResumeAllowed && resumeActions
      ? resumeActions
      : {
          worktree: { worktreeId: null, disabled: true },
          newTab: { worktreeId: null, disabled: true }
        }

  return (
    <div
      ref={measureElement}
      data-index={index}
      data-selected={selected ? 'true' : undefined}
      className="left-0 w-full ai-vault-session-row absolute top-0"
      style={{ transform: `translateY(${start}px)` }}
    >
      <VaultSessionRow
        session={row.session}
        searchHit={searchHit}
        sourceHostLabel={sourceHostLabel}
        liveState={getSessionLiveState(row.session)}
        resumeStartup={resumeStartup}
        realHomeResumeStartup={
          canBuildResumeStartup
            ? buildResumeStartup({ ...row.session, codexHome: null }, resumeState?.worktreeId)
            : resumeStartup
        }
        worktreeInfo={worktreeInfo}
        vaultScope={vaultScope}
        detailsExpanded={detailsExpanded}
        resumeDisabled={resumeDisabled}
        resumeLabel={resumeLabel}
        resumeActions={visibleResumeActions}
        onToggleDetails={() => {
          onSelect?.(index)
          onToggleSessionDetails(row.session.id)
        }}
        onPick={
          onPickSession
            ? () => {
                onSelect?.(index)
                onPickSession(row.session)
              }
            : undefined
        }
        originalPaneTarget={originalPaneTarget}
        onJumpToOriginalPane={
          canJumpToOriginalPane ? () => onJumpToOriginalPane(row.session) : undefined
        }
        resumeHidden={structuredSessionOpen}
        showJumpToWorktree={showJumpToWorktree}
        onJumpToWorktree={worktreeJumpId ? () => onJumpToWorktree(worktreeJumpId) : undefined}
        subagentResume={{ getState: getSessionResumeState, onResume }}
        onResume={() => {
          if (resumeWorktreeId) {
            onResume(row.session, resumeWorktreeId)
          }
        }}
        onContinueInNewSession={
          searchResumeAllowed && continuationWorktreeId
            ? () => onContinueInNewSession(row.session, continuationWorktreeId)
            : undefined
        }
        onResumeInNewChat={
          resumeInNewChatWorkspaceId
            ? () => onResumeInNewChat(row.session, resumeInNewChatWorkspaceId)
            : undefined
        }
        onResumeInNewCli={
          resumeInNewCliWorktreeId
            ? () => onResumeInNewCli(row.session, resumeInNewCliWorktreeId)
            : undefined
        }
        onResumeInWorktree={() => {
          if (searchResumeAllowed && resumeActions?.worktree.worktreeId) {
            onResume(row.session, resumeActions.worktree.worktreeId)
          }
        }}
        onResumeInNewTab={() => {
          if (searchResumeAllowed && resumeActions?.newTab.worktreeId) {
            onResume(row.session, resumeActions.newTab.worktreeId)
          }
        }}
        onCopyResume={
          searchResumeAllowed && resumeGating.canCopyResumeCommand
            ? () => onCopyResume(row.session, resumeState?.worktreeId)
            : undefined
        }
        onCopyId={() => onCopyId(row.session)}
        onCopyPath={searchPathAllowed ? () => onCopyPath(row.session) : undefined}
        onOpenLog={searchPathAllowed && canOpenLogInOrca ? () => onOpenLog(row.session) : undefined}
        onRevealLog={
          searchPathAllowed && canOpenLocalSessionPaths ? () => onRevealLog(row.session) : undefined
        }
        onOpenCwd={
          searchPathAllowed && canOpenLocalSessionPaths && row.session.cwd
            ? () => onOpenCwd(row.session)
            : undefined
        }
        onRevealArtifacts={
          searchPathAllowed && canOpenLocalSessionPaths && row.session.antigravityArtifactPath
            ? () => onRevealArtifacts(row.session)
            : undefined
        }
        onRequestDelete={searchPathAllowed ? onRequestDelete : undefined}
      />
    </div>
  )
}, sameRowProps)
