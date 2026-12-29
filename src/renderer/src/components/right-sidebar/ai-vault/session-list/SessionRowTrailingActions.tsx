import { useEffect, useState } from 'react'
import type React from 'react'
import {
  ChevronDown,
  LocateFixed,
  MessageSquarePlus,
  MoreHorizontal,
  PanelTopOpen,
  Play
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { agentLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { useTranslate } from '@/i18n/use-translate'
import { SessionTime } from './ai-vault-session-time'
import { SessionActionMenuItems } from './AiVaultSessionActionMenuItems'
import { aiVaultWorktreeJumpTooltip } from '@/lib/agent-session/resume/history/ai-vault-session-worktree-affordances'
import type { AiVaultSessionWorktreeInfo } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'

// Collapse hover actions so the prompt keeps full width until hover/focus; touch actions stay visible.
const HOVER_ACTION_GROUP_BASE = 'flex items-center gap-1 transition-[max-width,margin,opacity]'

const HOVER_ACTION_GROUP_COLLAPSED =
  'can-hover:max-w-0 can-hover:-ml-1 can-hover:overflow-hidden can-hover:opacity-0 [@media(hover:none)]:opacity-100'

const HOVER_ACTION_GROUP_REVEALED =
  'group-hover/session-row:max-w-none group-hover/session-row:ml-0 group-hover/session-row:overflow-visible group-hover/session-row:opacity-100 group-focus-within/session-row:max-w-none group-focus-within/session-row:ml-0 group-focus-within/session-row:overflow-visible group-focus-within/session-row:opacity-100'

const HOVER_ACTION_GROUP_CLASS = `${HOVER_ACTION_GROUP_BASE} ${HOVER_ACTION_GROUP_COLLAPSED} ${HOVER_ACTION_GROUP_REVEALED}`

const HOVER_ACTION_CLASS =
  'can-hover:pointer-events-none group-hover/session-row:pointer-events-auto group-focus-within/session-row:pointer-events-auto focus-visible:pointer-events-auto'
// Jump and handoff are also available in the overflow menu.
const SECONDARY_ACTION_SIZE = '@max-[320px]/ai-vault:hidden [@media(hover:none)]:hidden'
const SECONDARY_ACTION_CLASS = `${HOVER_ACTION_CLASS} ${SECONDARY_ACTION_SIZE}`

export function SessionRowTrailingActions({
  session,
  detailsExpanded,
  detailsId,
  detailsTooltip,
  resumeDisabled,
  resumeHidden = false,
  resumeLabel,
  worktreeInfo,
  onToggleDetails,
  onJumpToOriginalPane,
  showJumpToWorktree,
  onJumpToWorktree,
  onResume,
  onContinueInNewSession,
  onResumeInNewChat,
  onResumeInNewCli,
  onCopyResume,
  onReferenceConversation,
  onCopyReference,
  onCopyId,
  onCopyPath,
  onOpenLog,
  onRevealLog,
  onOpenCwd,
  onRevealArtifacts,
  deleteBlockedReason,
  onRequestDelete,
  actionsHidden = false
}: {
  session: AiVaultSession
  detailsExpanded: boolean
  detailsId: string
  detailsTooltip: string
  resumeDisabled: boolean
  resumeHidden?: boolean
  resumeLabel: string
  worktreeInfo: AiVaultSessionWorktreeInfo | null
  onToggleDetails: () => void
  onJumpToOriginalPane?: () => void
  showJumpToWorktree: boolean
  onJumpToWorktree?: () => void
  onResume: () => void
  onContinueInNewSession?: () => void
  /** Passed through to the overflow menu only; the resting row keeps its two-icon budget. */
  onResumeInNewChat?: () => void
  onResumeInNewCli?: () => void
  onCopyResume?: () => void
  onReferenceConversation?: () => void
  onCopyReference?: () => void
  onCopyId: () => void
  onCopyPath?: () => void
  onOpenLog?: () => void
  onRevealLog?: () => void
  onOpenCwd?: () => void
  onRevealArtifacts?: () => void
  deleteBlockedReason: string | null
  onRequestDelete?: () => void
  /** Only the details toggle shows. */
  actionsHidden?: boolean
}) {
  const t = useTranslate()
  const agent = agentLabel(session.agent)
  const jumpToWorktreeTooltip = aiVaultWorktreeJumpTooltip(worktreeInfo, t)
  const [menuOpen, setMenuOpen] = useState(false)
  const descriptionId = `${detailsId}-title ${detailsId}-time ${detailsId}-metadata`

  // Why: the wrapper's pointerdown stopPropagation hides this click from other menus' outside-dismiss.
  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const closeMenu = (): void => setMenuOpen(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
  }, [menuOpen])

  const handleMenuOpenChange = (open: boolean): void => {
    if (open) {
      window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
    }
    setMenuOpen(open)
  }

  return (
    <div
      className="flex shrink-0 items-center gap-1"
      data-ai-vault-session-actions="true"
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {actionsHidden ? null : (
        <div className={HOVER_ACTION_GROUP_CLASS}>
          {onJumpToOriginalPane ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t(
                    'auto.components.right.sidebar.AiVaultSessionRow.jumpToOriginalPane',
                    'Jump to Original Pane'
                  )}
                  draggable={false}
                  onClick={(event) => {
                    event.stopPropagation()
                    onJumpToOriginalPane()
                  }}
                  data-testid="ai-vault-session-jump-original-pane"
                  className={SECONDARY_ACTION_CLASS}
                >
                  <LocateFixed className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t(
                  'auto.components.right.sidebar.AiVaultSessionRow.jumpToOriginalPane',
                  'Jump to Original Pane'
                )}
              </TooltipContent>
            </Tooltip>
          ) : null}
          {showJumpToWorktree ? (
            <Tooltip>
              <WorktreeJumpTooltipTrigger
                disabled={!onJumpToWorktree}
                ariaLabel={jumpToWorktreeTooltip}
                onJumpToWorktree={onJumpToWorktree}
              />
              <TooltipContent side="top" sideOffset={4}>
                {jumpToWorktreeTooltip}
              </TooltipContent>
            </Tooltip>
          ) : null}
          {!resumeHidden ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={resumeLabel}
                  disabled={resumeDisabled}
                  draggable={false}
                  onClick={(event) => {
                    event.stopPropagation()
                    onResume()
                  }}
                  data-testid="ai-vault-session-resume"
                  // Gate hover hit targets with visibility while keeping touch controls tappable.
                  className={HOVER_ACTION_CLASS}
                >
                  <Play className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {resumeLabel}
              </TooltipContent>
            </Tooltip>
          ) : null}
          {onContinueInNewSession ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t(
                    'components.agentSessionContinuation.handOffToAnotherAgent',
                    'Hand Off to Agent'
                  )}
                  draggable={false}
                  onClick={(event) => {
                    event.stopPropagation()
                    onContinueInNewSession()
                  }}
                  data-testid="ai-vault-session-continue-in-new-session"
                  className={SECONDARY_ACTION_CLASS}
                >
                  <MessageSquarePlus className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t(
                  'components.agentSessionContinuation.handOffToAnotherAgent',
                  'Hand Off to Agent'
                )}
              </TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            className="w-auto min-w-6"
            aria-describedby={descriptionId}
            aria-label={t(
              'auto.components.right.sidebar.AiVaultSessionRow.toggleSessionDetails',
              '{{value0}} session details',
              { value0: agent }
            )}
            aria-expanded={detailsExpanded}
            aria-controls={detailsId}
            draggable={false}
            onClick={(event) => {
              event.stopPropagation()
              onToggleDetails()
            }}
            data-testid="ai-vault-session-toggle-details"
          >
            {/* Keep the timestamp's hit area when the chevron replaces it under the pointer. */}
            <span className="inline-grid grid-flow-col place-items-center gap-1">
              <span
                id={`${detailsId}-time`}
                className={cn(
                  'col-start-1 row-start-1 font-normal tabular-nums',
                  !actionsHidden &&
                    'can-hover:group-hover/session-row:opacity-0 can-hover:group-focus-within/session-row:opacity-0'
                )}
              >
                <SessionTime value={session.updatedAt ?? session.modifiedAt} />
              </span>
              <ChevronDown
                className={cn(
                  'size-3.5 transition-transform motion-reduce:transition-none',
                  detailsExpanded && 'rotate-180',
                  !actionsHidden &&
                    'can-hover:col-start-1 can-hover:row-start-1 can-hover:opacity-0 can-hover:group-hover/session-row:opacity-100 can-hover:group-focus-within/session-row:opacity-100'
                )}
              />
            </span>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {agent} · {detailsTooltip}
        </TooltipContent>
      </Tooltip>
      {actionsHidden ? null : (
        <DropdownMenu open={menuOpen} onOpenChange={handleMenuOpenChange}>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-describedby={descriptionId}
                  aria-label={t(
                    'auto.components.right.sidebar.AiVaultSessionRow.moreSessionActions',
                    'More Session Actions'
                  )}
                  draggable={false}
                  data-testid="ai-vault-session-more-actions"
                  onClick={(event) => event.stopPropagation()}
                >
                  <MoreHorizontal className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('auto.components.right.sidebar.AiVaultSessionRow.moreActions', 'More Actions')}
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end">
            <SessionActionMenuItems
              onReferenceConversation={onReferenceConversation}
              onCopyReference={onCopyReference}
              resumeDisabled={resumeDisabled}
              resumeHidden={resumeHidden}
              resumeLabel={resumeLabel}
              onResume={onResume}
              onContinueInNewSession={onContinueInNewSession}
              onResumeInNewChat={onResumeInNewChat}
              onResumeInNewCli={onResumeInNewCli}
              onJumpToOriginalPane={onJumpToOriginalPane}
              showJumpToWorktree={showJumpToWorktree}
              jumpWorkspaceId={worktreeInfo?.worktreeId}
              onJumpToWorktree={onJumpToWorktree}
              onCopyResume={onCopyResume}
              onCopyId={onCopyId}
              onCopyPath={onCopyPath}
              onOpenLog={onOpenLog}
              onRevealLog={onRevealLog}
              onOpenCwd={onOpenCwd}
              onRevealArtifacts={onRevealArtifacts}
              deleteBlockedReason={deleteBlockedReason}
              onDelete={onRequestDelete}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}

function WorktreeJumpTooltipTrigger({
  disabled,
  ariaLabel,
  onJumpToWorktree
}: {
  disabled: boolean
  ariaLabel: string
  onJumpToWorktree?: () => void
}): React.JSX.Element {
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={ariaLabel}
      disabled={disabled}
      draggable={false}
      onClick={(event) => {
        event.stopPropagation()
        onJumpToWorktree?.()
      }}
      data-testid="ai-vault-session-jump-worktree"
      className={cn(SECONDARY_ACTION_SIZE, !disabled && HOVER_ACTION_CLASS)}
    >
      <PanelTopOpen className="size-3.5" />
    </Button>
  )

  if (!disabled) {
    return <TooltipTrigger asChild>{button}</TooltipTrigger>
  }

  return (
    <TooltipTrigger asChild>
      <span
        className={cn('inline-flex', SECONDARY_ACTION_CLASS)}
        onClick={(event) => event.stopPropagation()}
      >
        {button}
      </span>
    </TooltipTrigger>
  )
}
