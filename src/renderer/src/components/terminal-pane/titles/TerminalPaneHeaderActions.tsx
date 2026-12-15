import { MessageSquarePlus, SquareSplitVertical, SquareTerminal, X } from 'lucide-react'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { NativeChatSettingsButton } from '../../native-chat/appearance/NativeChatSettingsButton'
import { TerminalPaneResumeInChatButton } from '../chat/TerminalPaneResumeInChatButton'
import { TerminalPaneSwarmBoardButton } from '../swarm/TerminalPaneSwarmBoardButton'

export function TerminalPaneHeaderActions({
  tabId,
  worktreeId,
  pane,
  title,
  isActivePane,
  showSplitButton,
  showCloseButton,
  splitRightLabel,
  closeLabel,
  canShowTerminal,
  onShowTerminal,
  canResumeInNewNativeChat,
  canContinueAgentSessionInNewSession,
  onContinueAgentSessionInNewSession,
  onSplitPane,
  onRemoveTitle,
  onClosePane
}: {
  tabId: string
  worktreeId: string
  pane: ManagedPane
  title: string | undefined
  isActivePane: boolean
  showSplitButton: boolean
  showCloseButton: boolean
  splitRightLabel: string
  closeLabel: string
  canShowTerminal?: boolean
  onShowTerminal?: () => void
  canResumeInNewNativeChat?: boolean
  canContinueAgentSessionInNewSession?: boolean
  onContinueAgentSessionInNewSession?: (pane: ManagedPane) => void
  onSplitPane: (pane: ManagedPane, direction: 'vertical' | 'horizontal') => void
  onRemoveTitle: (paneId: number) => void
  onClosePane: (paneId: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const paneKey = makePaneKey(tabId, pane.leafId)
  return (
    <div className="pane-title-actions flex shrink-0 items-center">
      {canContinueAgentSessionInNewSession && isActivePane ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="pane-title"
              size="icon-xs"
              aria-label={t(
                'components.agentSessionContinuation.handOffToAnotherAgent',
                'Hand off to agent'
              )}
              onClick={(event) => {
                event.stopPropagation()
                onContinueAgentSessionInNewSession?.(pane)
              }}
            >
              <MessageSquarePlus className="size-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t('components.agentSessionContinuation.handOffToAnotherAgent', 'Hand off to agent')}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {!canShowTerminal && isActivePane ? (
        <TerminalPaneSwarmBoardButton paneKey={paneKey} worktreeId={worktreeId} />
      ) : null}
      {canShowTerminal && isActivePane ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="pane-title"
              size="icon-xs"
              aria-label={t('components.native-chat.toggle.showTerminal', 'Show terminal')}
              onClick={(event) => {
                event.stopPropagation()
                onShowTerminal?.()
              }}
            >
              <SquareTerminal className="size-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t('components.native-chat.toggle.showTerminal', 'Show terminal')}
          </TooltipContent>
        </Tooltip>
      ) : canResumeInNewNativeChat && isActivePane ? (
        <TerminalPaneResumeInChatButton tabId={tabId} worktreeId={worktreeId} paneKey={paneKey} />
      ) : null}
      {showSplitButton ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="pane-title"
              size="icon-xs"
              data-contextual-tour-target={isActivePane ? 'terminal-pane-split-target' : undefined}
              aria-label={splitRightLabel}
              onClick={(event) => {
                event.stopPropagation()
                onSplitPane(pane, 'vertical')
              }}
            >
              <SquareSplitVertical className="size-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {splitRightLabel}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {title ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="pane-title-close"
              size="icon-xs"
              onClick={(event) => {
                event.stopPropagation()
                onRemoveTitle(pane.id)
              }}
              aria-label={t(
                'auto.components.terminal.pane.TerminalPane.f984ab2a30',
                'Remove pane title: {{value0}}',
                { value0: title }
              )}
            >
              <X className="size-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t('auto.components.terminal.pane.TerminalPane.ac112e9036', 'Remove title')}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {showCloseButton ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="pane-title-close"
              size="icon-xs"
              onClick={(event) => {
                event.stopPropagation()
                onClosePane(pane.id)
              }}
              aria-label={closeLabel}
            >
              <X className="size-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {closeLabel}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {canShowTerminal && isActivePane ? <NativeChatSettingsButton /> : null}
    </div>
  )
}
