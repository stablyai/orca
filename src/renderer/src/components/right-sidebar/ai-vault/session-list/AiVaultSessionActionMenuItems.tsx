import {
  Copy,
  FileJson,
  FolderOpen,
  LocateFixed,
  MessageSquarePlus,
  PanelTopOpen,
  Play,
  Trash2
} from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { MenuItemBlockedReason } from '@/components/ui/menu-item-blocked-reason'
import { useTranslate } from '@/i18n/use-translate'
import {
  ConversationMarkdownMenuItem,
  readStructuredConversationMarkdown
} from '@/components/native-chat/messages/actions/ConversationMarkdownMenuItem'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  AI_VAULT_SINGLE_HOST_LIST_TIMEOUT_MS,
  isAiVaultSessionResumableContent,
  type AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import { isCursorAcpSessionStorePath } from '#shared/ai-vault/session-display/cursor-acp-session-path'
import { AiVaultSessionSurfaceSwitchMenuItems } from './AiVaultSessionSurfaceSwitchMenuItems'
import { isAiVaultFolderWorkspaceId } from '@/lib/agent-session/resume/history/ai-vault-session-worktree-affordances'

export function SessionActionMenuItems({
  session,
  menuKind = 'dropdown',
  resumeDisabled,
  resumeLabel,
  resumeHidden = false,
  onResume,
  onContinueInNewSession,
  onResumeInNewChat,
  onResumeInNewCli,
  onJumpToOriginalPane,
  showJumpToWorktree,
  jumpWorkspaceId,
  onJumpToWorktree,
  onCopyResume,
  onCopyId,
  onCopyPath,
  onOpenLog,
  onRevealLog,
  onOpenCwd,
  onRevealArtifacts,
  deleteBlockedReason,
  onDelete
}: {
  menuKind?: 'dropdown' | 'context'
  session?: AiVaultSession
  resumeDisabled: boolean
  resumeLabel: string
  resumeHidden?: boolean
  onResume: () => void
  onContinueInNewSession?: () => void
  onResumeInNewChat?: () => void
  // Offered only on rows native chat owns, where it forks: see ai-vault-session-cli-fork.
  onResumeInNewCli?: () => void
  onJumpToOriginalPane?: () => void
  showJumpToWorktree: boolean
  jumpWorkspaceId?: string | null
  onJumpToWorktree?: () => void
  // Hide resume-command copy for zero-turn sessions; it would reopen an empty conversation despite not-saved status.
  onCopyResume?: () => void
  onCopyId: () => void
  onCopyPath?: () => void
  onOpenLog?: () => void
  onRevealLog?: () => void
  onOpenCwd?: () => void
  onRevealArtifacts?: () => void
  // Null when Delete is offered; otherwise the tooltip explaining why it isn't.
  deleteBlockedReason: string | null
  onDelete?: () => void
}) {
  const t = useTranslate()
  const Item = menuKind === 'context' ? ContextMenuItem : DropdownMenuItem
  const Separator = menuKind === 'context' ? ContextMenuSeparator : DropdownMenuSeparator
  const hasLocalPathActions = Boolean(onOpenLog || onRevealLog || onOpenCwd || onRevealArtifacts)
  // Why: Jump/Resume items act on this conversation; the hand-off starts a new one, so it sits apart.
  const hasItemsAboveHandOff = Boolean(
    onJumpToOriginalPane ||
    showJumpToWorktree ||
    !resumeHidden ||
    onResumeInNewChat ||
    onResumeInNewCli ||
    onCopyResume
  )
  const deleteLabel = t('auto.components.right.sidebar.AiVaultSessionRow.delete', 'Delete')
  return (
    <>
      {onJumpToOriginalPane ? (
        <Item onSelect={onJumpToOriginalPane}>
          <LocateFixed className="size-3.5" />
          {t(
            'auto.components.right.sidebar.AiVaultSessionRow.jumpToOriginalPane',
            'Jump to Original Pane'
          )}
        </Item>
      ) : null}
      {showJumpToWorktree ? (
        <Item disabled={!onJumpToWorktree} onSelect={onJumpToWorktree}>
          <PanelTopOpen className="size-3.5" />
          {isAiVaultFolderWorkspaceId(jumpWorkspaceId)
            ? t(
                'auto.components.right.sidebar.AiVaultSessionWorktree.jumpToFolder',
                'Jump to Folder'
              )
            : t(
                'auto.components.right.sidebar.AiVaultSessionRow.jumpToWorktree',
                'Jump to Worktree'
              )}
        </Item>
      ) : null}
      {!resumeHidden ? (
        <Item disabled={resumeDisabled} onSelect={onResume}>
          <Play className="size-3.5" />
          {resumeLabel}
        </Item>
      ) : null}
      <AiVaultSessionSurfaceSwitchMenuItems
        action="resume"
        menuKind={menuKind}
        tooltipSide={menuKind === 'context' ? 'right' : 'left'}
        onResumeInNewChat={onResumeInNewChat}
        onResumeInNewCli={onResumeInNewCli}
      />
      {onCopyResume ? (
        <Item onSelect={onCopyResume}>
          <Copy className="size-3.5" />
          {t(
            'auto.components.right.sidebar.AiVaultSessionRow.copyResumeCommand',
            'Copy Resume Command'
          )}
        </Item>
      ) : null}
      {onContinueInNewSession ? (
        <>
          {hasItemsAboveHandOff ? <Separator /> : null}
          <Item onSelect={onContinueInNewSession}>
            <MessageSquarePlus className="size-3.5" />
            {t('components.agentSessionContinuation.handOffToAnotherAgent', 'Hand Off to Agent')}
          </Item>
        </>
      ) : null}
      {hasLocalPathActions ? (
        <>
          <Separator />
          {onOpenLog ? (
            <Item onSelect={onOpenLog}>
              <FileJson className="size-3.5" />
              {t('auto.components.right.sidebar.AiVaultSessionRow.openLog', 'Open Log')}
            </Item>
          ) : null}
          {onRevealLog ? (
            <Item onSelect={onRevealLog}>
              <FolderOpen className="size-3.5" />
              {t('auto.components.right.sidebar.AiVaultSessionRow.revealLog', 'Reveal Log')}
            </Item>
          ) : null}
          {onOpenCwd ? (
            <Item onSelect={onOpenCwd}>
              <FolderOpen className="size-3.5" />
              {t(
                'auto.components.right.sidebar.AiVaultSessionRow.openWorkingDirectory',
                'Open Working Directory'
              )}
            </Item>
          ) : null}
          {onRevealArtifacts ? (
            <Item onSelect={onRevealArtifacts}>
              <FolderOpen className="size-3.5" />
              {t(
                'auto.components.right.sidebar.AiVaultSessionRow.revealArtifactsFolder',
                'Reveal Artifacts Folder'
              )}
            </Item>
          ) : null}
        </>
      ) : null}
      <Separator />
      <Item onSelect={onCopyId}>
        {t('auto.components.right.sidebar.AiVaultSessionRow.copySessionId', 'Copy Session ID')}
      </Item>
      {session &&
      isAiVaultSessionResumableContent(session) &&
      (session.structuredSession || !isCursorAcpSessionStorePath(session.filePath)) ? (
        <ConversationMarkdownMenuItem
          menuKind={menuKind}
          read={async () => {
            const target = structuredAgentSessionTargetForHost(session.executionHostId)
            if (session.structuredSession) {
              return readStructuredConversationMarkdown(target, session.structuredSession.sessionId)
            }
            if (
              !target ||
              (isWebClientLocation() &&
                (target.kind !== 'environment' ||
                  target.environmentId !== getActiveWebEnvironmentOrNull()?.id))
            ) {
              throw new Error('Session History is unavailable for this host.')
            }
            const { agent, sessionId, filePath } = session
            const text = await callRuntimeRpc(
              target,
              'aiVault.exportConversationMarkdown',
              { agent, sessionId, filePath },
              { timeoutMs: AI_VAULT_SINGLE_HOST_LIST_TIMEOUT_MS, wake: true }
            )
            if (typeof text !== 'string') {
              throw new Error('The host could not export the conversation.')
            }
            return text
          }}
        />
      ) : null}
      {onCopyPath ? (
        <Item onSelect={onCopyPath}>
          {t('auto.components.right.sidebar.AiVaultSessionRow.copyLogPath', 'Copy Log Path')}
        </Item>
      ) : null}
      {onDelete ? (
        <>
          <Separator />
          <MenuItemBlockedReason
            reason={deleteBlockedReason}
            label={deleteLabel}
            side={menuKind === 'context' ? 'right' : 'left'}
            render={(blocked) => (
              <Item
                variant="destructive"
                {...blocked}
                onSelect={deleteBlockedReason ? undefined : onDelete}
              >
                <Trash2 className="size-3.5" />
                {deleteLabel}
              </Item>
            )}
          />
        </>
      ) : null}
    </>
  )
}
