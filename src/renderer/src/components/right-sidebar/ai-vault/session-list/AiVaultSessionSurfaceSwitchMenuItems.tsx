import {
  MessagesSquare,
  PanelBottomClose,
  PanelRightClose,
  SquareTerminal,
  Plus
} from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { ResumeInNewCliTooltipText } from '../session-actions/ai-vault-session-cli-fork-copy'
import { AI_VAULT_TERMINAL_FORK_PLACEMENTS } from '@/lib/agent-session/resume/history/ai-vault-terminal-fork-placement'
import type { AiVaultTerminalForkPlacement } from '@/lib/agent-session/resume/history/ai-vault-terminal-fork-placement'

/** History opens a new tab; active-tab controls switch surfaces. A CLI fork can open in a new tab or split one. */
export function AiVaultSessionSurfaceSwitchMenuItems({
  action,
  menuKind,
  tooltipSide,
  chatPending,
  onResumeInNewChat,
  onResumeInNewCli,
  cliPending = false,
  showCliTooltip = true
}: {
  action: 'resume' | 'switch'
  menuKind: 'dropdown' | 'context'
  tooltipSide: 'left' | 'right'
  chatPending?: boolean
  onResumeInNewChat?: (event: Event) => void
  onResumeInNewCli?: (event: Event, placement: AiVaultTerminalForkPlacement) => void
  cliPending?: boolean
  /** Off where no chat owns the conversation, so the tooltip's "this chat stays unchanged" would mislead. */
  showCliTooltip?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const Item = menuKind === 'context' ? ContextMenuItem : DropdownMenuItem
  const Sub = menuKind === 'context' ? ContextMenuSub : DropdownMenuSub
  const SubTrigger = menuKind === 'context' ? ContextMenuSubTrigger : DropdownMenuSubTrigger
  const SubContent = menuKind === 'context' ? ContextMenuSubContent : DropdownMenuSubContent
  const placementLabel = (placement: AiVaultTerminalForkPlacement): string => {
    if (placement === 'split-right') {
      return t('components.aiVaultSessionRow.resumeInNewCliSplitRight', 'Split right')
    }
    if (placement === 'split-down') {
      return t('components.aiVaultSessionRow.resumeInNewCliSplitDown', 'Split down')
    }
    return t('components.aiVaultSessionRow.resumeInNewCliNewTab', 'New tab')
  }
  const placementIcon = (placement: AiVaultTerminalForkPlacement): React.JSX.Element => {
    if (placement === 'split-right') {
      return <PanelRightClose className="size-3.5" />
    }
    if (placement === 'split-down') {
      return <PanelBottomClose className="size-3.5" />
    }
    return <Plus className="size-3.5" />
  }
  const cliTrigger = (
    <SubTrigger disabled={cliPending} aria-busy={cliPending || undefined}>
      {cliPending ? (
        <LoadingSpinner className="size-3.5" />
      ) : (
        <SquareTerminal className="size-3.5" />
      )}
      {action === 'resume'
        ? t(
            'auto.components.right.sidebar.AiVaultSessionRow.resumeInNewCli',
            'Resume in New Terminal'
          )
        : t(
            'components.tab.bar.SortableTabContextMenu.switchToTerminalView',
            'Continue in terminal'
          )}
    </SubTrigger>
  )
  return (
    <>
      {onResumeInNewChat ? (
        <Item
          onSelect={onResumeInNewChat}
          disabled={chatPending}
          aria-busy={chatPending || undefined}
        >
          <MessagesSquare className="size-3.5" />
          {action === 'resume'
            ? t(
                'auto.components.right.sidebar.AiVaultSessionRow.resumeInNewNativeChat',
                'Resume in New Chat'
              )
            : t('components.tab.bar.SortableTabContextMenu.switchToChatView', 'Continue in chat')}
        </Item>
      ) : null}
      {onResumeInNewCli ? (
        <Sub>
          {showCliTooltip ? (
            <Tooltip>
              <TooltipTrigger asChild>{cliTrigger}</TooltipTrigger>
              <TooltipContent side={tooltipSide} sideOffset={8}>
                <ResumeInNewCliTooltipText />
              </TooltipContent>
            </Tooltip>
          ) : (
            cliTrigger
          )}
          <SubContent className="min-w-[10rem]">
            {AI_VAULT_TERMINAL_FORK_PLACEMENTS.map((placement) => (
              <Item key={placement} onSelect={(event) => onResumeInNewCli(event, placement)}>
                {placementIcon(placement)}
                {placementLabel(placement)}
              </Item>
            ))}
          </SubContent>
        </Sub>
      ) : null}
    </>
  )
}
