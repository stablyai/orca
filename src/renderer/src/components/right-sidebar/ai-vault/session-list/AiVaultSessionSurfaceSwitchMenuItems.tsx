import { MessagesSquare, SquareTerminal } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { ResumeInNewCliTooltipText } from '../session-actions/ai-vault-session-cli-fork-copy'

export function AiVaultSessionSurfaceSwitchMenuItems({
  menuKind,
  tooltipSide,
  iconClassName = 'size-3.5',
  onResumeInNewChat,
  onResumeInNewCli,
  cliPending = false
}: {
  menuKind: 'dropdown' | 'context'
  tooltipSide: 'left' | 'right'
  iconClassName?: string
  onResumeInNewChat?: (event: Event) => void
  onResumeInNewCli?: (event: Event) => void
  cliPending?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const Item = menuKind === 'context' ? ContextMenuItem : DropdownMenuItem
  return (
    <>
      {onResumeInNewChat ? (
        <Item onSelect={onResumeInNewChat}>
          <MessagesSquare className={iconClassName} />
          {t(
            'auto.components.right.sidebar.AiVaultSessionRow.resumeInNewNativeChat',
            'Resume in New Chat'
          )}
        </Item>
      ) : null}
      {onResumeInNewCli ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Item onSelect={onResumeInNewCli} disabled={cliPending} aria-busy={cliPending}>
              {cliPending ? (
                <LoadingSpinner className={iconClassName} />
              ) : (
                <SquareTerminal className={iconClassName} />
              )}
              {t(
                'components.tab.bar.SortableTabContextMenu.openTerminalCopy',
                'Open a copy in terminal'
              )}
            </Item>
          </TooltipTrigger>
          <TooltipContent side={tooltipSide} sideOffset={8}>
            <ResumeInNewCliTooltipText />
          </TooltipContent>
        </Tooltip>
      ) : null}
    </>
  )
}
