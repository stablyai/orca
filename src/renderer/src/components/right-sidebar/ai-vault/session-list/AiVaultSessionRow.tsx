import {
  copyConversationReference,
  referenceConversationInFocusedChat
} from '@/components/native-chat/conversation-reference-insertion'
import {
  orcaChatGroupDeleteReason,
  useOrcaChatDeleteHostReason
} from '@/lib/agent-session/chat-deletion/orca-chat-delete'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/groups/bot-group'
import { isAntigravityReferenceSession } from '../../../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { writeConversationReferenceDrag } from '@/lib/conversation-reference-drag'
import { aiVaultConversationReference } from '@/lib/ai-vault-conversation-reference'
import type { AiVaultSubagentResumeActions } from './AiVaultSessionSubagents'
import { useCallback, useId, useRef } from 'react'
import type React from 'react'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { cn } from '@/lib/class-names'
import {
  AI_VAULT_SESSION_DRAG_END_EVENT,
  AI_VAULT_SESSION_DRAG_START_EVENT,
  writeAiVaultSessionDragData
} from '@/lib/agent-session/resume/history/ai-vault-session-drag'
import {
  isAiVaultSessionRecoverableEmpty,
  type AiVaultScope,
  type AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultResumeStartup } from '../../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { useTranslate } from '@/i18n/use-translate'
import { SessionInlineDetails } from './AiVaultSessionDetails'
import { sessionListPreview } from '#shared/ai-vault/session-display/ai-vault-session-list-preview'
import { SessionActionMenuItems } from './AiVaultSessionActionMenuItems'
import { SessionRowTrailingActions } from './SessionRowTrailingActions'
import { aiVaultSessionDeleteBlockedReason } from '../session-actions/ai-vault-session-deletability'
import { useAiVaultSessionDeleteHost } from '../session-actions/ai-vault-session-delete-action'
import type { AiVaultSessionResumeActions } from '@/lib/agent-session/resume/history/ai-vault-session-resume'
import type { AiVaultSessionWorktreeInfo } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import { conversationRoleLabel, SessionMetadata } from './ai-vault-session-row-display'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import type { AiVaultSearchHit } from '../../../../../../shared/ai-vault/search/ai-vault-search-types'
import { AiVaultSearchEvidence } from '../search/AiVaultSearchEvidence'
import { useAiVaultSessionDisplayTitle } from './use-ai-vault-session-display-title'
import { ForkMarkedName } from '@/components/native-chat/fork/ForkMarkedName'
import type { AiVaultOriginalPaneTarget } from '../session-actions/ai-vault-original-pane'

function writeSessionDrag(
  transfer: DataTransfer,
  session: AiVaultSession,
  title: string,
  resumeStartup: AiVaultResumeStartup,
  realHomeResumeStartup: AiVaultResumeStartup
): void {
  const providerTitle = session.title.trim()
  // The drop rebuilds the prompt from the file path; a second copy could exceed the payload cap.
  const { prompt: _prompt, ...realHomeStartup } = realHomeResumeStartup
  writeAiVaultSessionDragData(transfer, {
    agent: session.agent,
    sessionId: session.sessionId,
    // Keep the provider title separate from `title`, which can reflect a manual tab rename.
    ...(providerTitle
      ? {
          sessionTitle: providerTitle,
          ...(session.titleKind ? { sessionTitleKind: session.titleKind } : {})
        }
      : {}),
    ...(session.structuredSession ? { structuredSession: session.structuredSession } : {}),
    title,
    command: resumeStartup.command,
    sessionFilePath: session.filePath,
    sessionExecutionHostId: session.executionHostId,
    codexHome: session.codexHome,
    // Send null for missing cwd so consumers can distinguish absence from older payloads without repinning support.
    sessionCwd: session.cwd ?? null,
    ...(resumeStartup.env ? { env: resumeStartup.env } : {}),
    ...(resumeStartup.envToDelete ? { envToDelete: resumeStartup.envToDelete } : {}),
    ...(resumeStartup.launchConfig ? { launchConfig: resumeStartup.launchConfig } : {}),
    ...(session.structuredSession ? {} : { realHomeStartup })
  })
}

export function VaultSessionRow({
  session,
  selected,
  liveState,
  resumeStartup,
  realHomeResumeStartup,
  worktreeInfo,
  vaultScope,
  detailsExpanded,
  resumeDisabled,
  resumeHidden,
  onToggleDetails,
  originalPaneTarget,
  onJumpToOriginalPane,
  showJumpToWorktree,
  onJumpToWorktree,
  onResume,
  onContinueInNewSession,
  onResumeInNewChat,
  onResumeInNewCli,
  resumeLabel: defaultResumeLabel,
  resumeActions,
  onResumeInWorktree,
  onResumeInNewTab,
  subagentResume,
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
  onPick
}: {
  session: AiVaultSession
  selected?: boolean
  liveState: AgentDotState | null
  resumeStartup: AiVaultResumeStartup
  realHomeResumeStartup: AiVaultResumeStartup
  worktreeInfo: AiVaultSessionWorktreeInfo | null
  vaultScope: AiVaultScope
  detailsExpanded: boolean
  resumeDisabled: boolean
  resumeHidden?: boolean
  onToggleDetails: () => void
  originalPaneTarget?: AiVaultOriginalPaneTarget | null
  onJumpToOriginalPane?: () => void
  showJumpToWorktree: boolean
  onJumpToWorktree?: () => void
  onResume: () => void
  onContinueInNewSession?: () => void
  onResumeInNewChat?: () => void
  onResumeInNewCli?: () => void
  resumeLabel: string
  resumeActions: AiVaultSessionResumeActions
  onResumeInWorktree: () => void
  onResumeInNewTab: () => void
  subagentResume?: AiVaultSubagentResumeActions
  onCopyResume?: () => void
  onCopyId: () => void
  onCopyPath?: () => void
  onOpenLog?: () => void
  onRevealLog?: () => void
  onOpenCwd?: () => void
  onRevealArtifacts?: () => void
  onRequestDelete?: (session: AiVaultSession) => void
  searchHit?: AiVaultSearchHit
  /** The host a search hit came from, set when hits span several hosts. */
  sourceHostLabel?: string
  /** Set in `/resume`'s picker: a click resumes the row, and the row offers no other action. */
  onPick?: () => void
}) {
  const t = useTranslate()
  const resumeLabel = isAntigravityReferenceSession(session)
    ? t('aiVault.continueInCli', 'Continue in CLI')
    : defaultResumeLabel
  const { title, forked } = useAiVaultSessionDisplayTitle(session, originalPaneTarget)
  const detailsId = useId()
  const latestTurn = !detailsExpanded && !searchHit ? sessionListPreview(session, title) : null
  const deleteHost = useAiVaultSessionDeleteHost(session)
  const chatDeleteHostReason = useOrcaChatDeleteHostReason(session.executionHostId)
  // An Orca chat is deleted by the host that owns it; the agent's own transcript stays.
  const deleteBlockedReason = session.structuredSession
    ? onRequestDelete
      ? isBotGroupMemberSession(session.structuredSession.sessionId)
        ? orcaChatGroupDeleteReason(t)
        : chatDeleteHostReason
      : t(
          'auto.components.right.sidebar.AiVaultSearchEvidence.sourceActionsUnavailable',
          'The transcript source is unavailable.'
        )
    : onRequestDelete
      ? aiVaultSessionDeleteBlockedReason(session, deleteHost, t)
      : t(
          'auto.components.right.sidebar.AiVaultSearchEvidence.sourceActionsUnavailable',
          'The transcript source is unavailable.'
        )
  const requestDelete = (): void => onRequestDelete?.(session)
  const referenceable =
    session.messageCount > 0 ||
    session.previewMessages.length > 0 ||
    Boolean(session.structuredSession)
  const draggable = !onPick && (!resumeDisabled || referenceable)
  const referenceActions = referenceable
    ? {
        onReferenceConversation: (): void =>
          void referenceConversationInFocusedChat(aiVaultConversationReference(session, title)),
        onCopyReference: (): void =>
          void copyConversationReference(aiVaultConversationReference(session, title))
      }
    : {}
  const detailsTooltip = detailsExpanded
    ? t('auto.components.right.sidebar.AiVaultSessionRow.hideDetails', 'Hide Details')
    : t('auto.components.right.sidebar.AiVaultSessionRow.showDetails', 'Show Details')
  const pressedActionsRef = useRef(false)
  const startResumeDrag = useCallback(
    (event: React.DragEvent<HTMLElement>): void => {
      event.stopPropagation()
      if (!draggable || pressedActionsRef.current) {
        event.preventDefault()
        return
      }
      if (resumeDisabled) {
        writeConversationReferenceDrag(
          event.dataTransfer,
          aiVaultConversationReference(session, title)
        )
        return
      }
      writeSessionDrag(event.dataTransfer, session, title, resumeStartup, realHomeResumeStartup)
      window.dispatchEvent(new Event(AI_VAULT_SESSION_DRAG_START_EVENT))
    },
    [draggable, resumeDisabled, realHomeResumeStartup, session, resumeStartup, title]
  )

  const body = (
    <div
      data-selected={selected ? 'true' : undefined}
      className="ai-vault-session-row group/session-row flex w-full min-w-0 cursor-pointer flex-col rounded-lg bg-foreground/5 px-2.5 py-2 text-left transition-colors hover:bg-foreground/10"
      onClick={(event) => {
        // Ignore portaled React clicks outside the row DOM so menu actions cannot expand the row.
        const target = event.target
        if (target instanceof Node && !event.currentTarget.contains(target)) {
          return
        }
        if (onPick) {
          onPick()
        } else {
          onToggleDetails()
        }
      }}
    >
      <div
        className={cn(
          'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1',
          draggable && 'cursor-grab active:cursor-grabbing'
        )}
        data-ai-vault-session-drag-handle={draggable ? 'true' : undefined}
        draggable={draggable}
        onPointerDownCapture={(event) => {
          pressedActionsRef.current =
            event.target instanceof Element &&
            event.target.closest('[data-ai-vault-session-actions]') !== null
        }}
        onDragStart={startResumeDrag}
        onDragEnd={() => {
          window.dispatchEvent(new Event(AI_VAULT_SESSION_DRAG_END_EVENT))
        }}
      >
        <div
          id={`${detailsId}-title`}
          dir="auto"
          className={cn(
            'min-w-0 text-start text-[13px] font-medium leading-5 text-foreground',
            detailsExpanded ? 'line-clamp-2 [overflow-wrap:anywhere]' : 'line-clamp-1'
          )}
          title={
            draggable
              ? [
                  t(
                    'components.native-chat.conversationReference.drag',
                    'Drag into a message to reference this conversation'
                  ),
                  ...(!resumeDisabled
                    ? [
                        t(
                          'auto.components.right.sidebar.AiVaultSessionRow.dragToResume',
                          'Drag to resume in a new tab'
                        )
                      ]
                    : [])
                ].join(' · ')
              : undefined
          }
        >
          {forked ? <ForkMarkedName name={title} /> : title}
        </div>
        <SessionRowTrailingActions
          session={session}
          detailsExpanded={detailsExpanded}
          detailsId={detailsId}
          detailsTooltip={detailsTooltip}
          resumeDisabled={resumeDisabled}
          resumeHidden={resumeHidden}
          resumeLabel={resumeLabel}
          worktreeInfo={worktreeInfo}
          onToggleDetails={onToggleDetails}
          onJumpToOriginalPane={onJumpToOriginalPane}
          showJumpToWorktree={showJumpToWorktree}
          onJumpToWorktree={onJumpToWorktree}
          onResume={onResume}
          onContinueInNewSession={onContinueInNewSession}
          onResumeInNewChat={onResumeInNewChat}
          onResumeInNewCli={onResumeInNewCli}
          onCopyResume={onCopyResume}
          {...referenceActions}
          onCopyId={onCopyId}
          onCopyPath={onCopyPath}
          onOpenLog={onOpenLog}
          onRevealLog={onRevealLog}
          onOpenCwd={onOpenCwd}
          onRevealArtifacts={onRevealArtifacts}
          deleteBlockedReason={deleteBlockedReason}
          onRequestDelete={requestDelete}
          actionsHidden={Boolean(onPick)}
        />
      </div>
      {searchHit ? <AiVaultSearchEvidence hit={searchHit} session={session} /> : null}
      {!detailsExpanded && !searchHit ? (
        <div
          dir="auto"
          className="mt-0.5 min-w-0 truncate text-start text-xs leading-4 text-muted-foreground"
        >
          {latestTurn ? (
            <>
              {latestTurn.role === 'user' && !session.subagentSource && !session.subagent ? (
                <bdi>{conversationRoleLabel(latestTurn.role, t)}: </bdi>
              ) : null}
              {latestTurn.text ?? t('aiVault.taskAssigned', 'Task assigned')}
            </>
          ) : isAiVaultSessionRecoverableEmpty(session) ? (
            t(
              'auto.components.right.sidebar.AiVaultSessionDetails.conversationNotSaved',
              'Conversation not saved'
            )
          ) : (
            t(
              'auto.components.right.sidebar.AiVaultSessionRow.noPreviewAvailable',
              'No conversation preview available'
            )
          )}
        </div>
      ) : null}
      <SessionMetadata
        session={session}
        liveState={liveState}
        detailsExpanded={detailsExpanded}
        id={`${detailsId}-metadata`}
        worktreeInfo={worktreeInfo}
        vaultScope={vaultScope}
        sourceHostLabel={sourceHostLabel}
      />
      {detailsExpanded ? (
        <SessionInlineDetails
          id={detailsId}
          session={session}
          worktreeInfo={worktreeInfo}
          vaultScope={vaultScope}
          resumeActions={resumeActions}
          onResumeInWorktree={onResumeInWorktree}
          onResumeInNewTab={onResumeInNewTab}
          subagentResume={onPick ? null : subagentResume}
          onContinueInNewSession={onContinueInNewSession}
          onResumeInNewChat={onResumeInNewChat}
          onResumeInNewCli={onResumeInNewCli}
          // The unsaved notice's "open the log" hint needs the button the picker hides.
          onOpenLog={onPick ? undefined : onOpenLog}
          actionsHidden={Boolean(onPick)}
        />
      ) : null}
    </div>
  )
  if (onPick) {
    return body
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild className="block w-full min-w-0">
        {body}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <SessionActionMenuItems
          menuKind="context"
          resumeDisabled={resumeDisabled}
          resumeHidden={resumeHidden}
          resumeLabel={resumeLabel}
          onJumpToOriginalPane={onJumpToOriginalPane}
          showJumpToWorktree={showJumpToWorktree}
          jumpWorkspaceId={worktreeInfo?.worktreeId}
          onJumpToWorktree={onJumpToWorktree}
          onResume={onResume}
          onContinueInNewSession={onContinueInNewSession}
          onResumeInNewChat={onResumeInNewChat}
          onResumeInNewCli={onResumeInNewCli}
          onCopyResume={onCopyResume}
          {...referenceActions}
          onCopyId={onCopyId}
          onCopyPath={onCopyPath}
          onOpenLog={onOpenLog}
          onRevealLog={onRevealLog}
          onOpenCwd={onOpenCwd}
          onRevealArtifacts={onRevealArtifacts}
          deleteBlockedReason={deleteBlockedReason}
          onDelete={requestDelete}
        />
      </ContextMenuContent>
    </ContextMenu>
  )
}
