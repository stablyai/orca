import { GitFork, PanelBottomClose, PanelRightClose, Plus } from 'lucide-react'
import {
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuItem
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { AI_VAULT_TERMINAL_FORK_PLACEMENTS } from '@/lib/agent-session/resume/history/ai-vault-terminal-fork-placement'
import type { AiVaultTerminalForkPlacement } from '@/lib/agent-session/resume/history/ai-vault-terminal-fork-placement'

/** Forks the pane's own CLI conversation into a copy, so the running conversation is left alone. */
export function PaneCliSessionForkMenuItems({
  onFork
}: {
  onFork: (placement: AiVaultTerminalForkPlacement) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="[&>svg:last-child]:size-3.5">
        <GitFork className="size-3.5 shrink-0" />
        {t('components.terminalPane.PaneCliSessionFork.resumeCopy', 'Fork this conversation')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-[10rem] whitespace-nowrap">
        {AI_VAULT_TERMINAL_FORK_PLACEMENTS.map((placement) => (
          <DropdownMenuItem key={placement} onSelect={() => onFork(placement)}>
            {placement === 'split-right' ? (
              <PanelRightClose className="size-3.5" />
            ) : placement === 'split-down' ? (
              <PanelBottomClose className="size-3.5" />
            ) : (
              <Plus className="size-3.5" />
            )}
            {placement === 'split-right'
              ? t('components.aiVaultSessionRow.resumeInNewCliSplitRight', 'Split right')
              : placement === 'split-down'
                ? t('components.aiVaultSessionRow.resumeInNewCliSplitDown', 'Split down')
                : t('components.aiVaultSessionRow.resumeInNewCliNewTab', 'New tab')}
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
