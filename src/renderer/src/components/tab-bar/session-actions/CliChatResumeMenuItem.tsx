import { MessagesSquare } from 'lucide-react'
import type { ContextMenuItem } from '@/components/ui/context-menu'
import type { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { CliChatResumeTooltipText } from './cli-chat-resume-tooltip'

/** Moves a terminal agent's conversation into a structured chat; in-place view switches say "Continue in chat". */
export function CliChatResumeMenuItem({
  Item,
  pending,
  onSelect
}: {
  Item: typeof ContextMenuItem | typeof DropdownMenuItem
  pending?: boolean
  onSelect: (event: Event) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Item onSelect={onSelect} disabled={pending} aria-busy={pending || undefined}>
          <MessagesSquare className="size-3.5" />
          {t(
            'auto.components.right.sidebar.AiVaultSessionRow.resumeInNewNativeChat',
            'Resume in New Chat'
          )}
        </Item>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        <CliChatResumeTooltipText />
      </TooltipContent>
    </Tooltip>
  )
}
