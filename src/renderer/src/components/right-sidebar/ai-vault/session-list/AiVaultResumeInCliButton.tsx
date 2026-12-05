import { SquareTerminal } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { ResumeInNewCliTooltipText } from '../session-actions/ai-vault-session-cli-fork-copy'
import {
  AI_VAULT_TERMINAL_FORK_PLACEMENTS,
  type AiVaultTerminalForkPlacement
} from '@/lib/agent-session/resume/history/ai-vault-terminal-fork-placement'

/** Its own menu: a CLI fork opens in a new tab or split beside the row's terminal target. */
export function ResumeInNewCliButton({
  onResume
}: {
  onResume: (event: Event, placement: AiVaultTerminalForkPlacement) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              draggable={false}
              onClick={(event) => event.stopPropagation()}
              className="h-7 shrink-0 px-2.5 text-[11px]"
            >
              <SquareTerminal className="size-3.5" />
              {t(
                'auto.components.right.sidebar.AiVaultSessionRow.resumeInNewCli',
                'Resume in New Terminal'
              )}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          <ResumeInNewCliTooltipText />
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start">
        {AI_VAULT_TERMINAL_FORK_PLACEMENTS.map((placement) => (
          <DropdownMenuItem key={placement} onSelect={(event) => onResume(event, placement)}>
            {placement === 'split-right'
              ? t('components.aiVaultSessionRow.resumeInNewCliSplitRight', 'Split right')
              : placement === 'split-down'
                ? t('components.aiVaultSessionRow.resumeInNewCliSplitDown', 'Split down')
                : t('components.aiVaultSessionRow.resumeInNewCliNewTab', 'New tab')}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
