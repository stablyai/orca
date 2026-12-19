import { ArrowRight, ChevronDown, FolderKanban, MessageSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { startTaskInChat, useCanStartTaskChat } from '@/lib/work-items/start-task-chat'
import type { TaskStartSource } from '@/lib/work-items/task-start-prompt'

export function TaskStartChatMenuItem({ source }: { source: TaskStartSource }): React.JSX.Element {
  const t = useTranslate()
  const canStartChat = useCanStartTaskChat()
  return (
    <DropdownMenuItem disabled={!canStartChat} onSelect={() => startTaskInChat(source)}>
      <MessageSquare className="size-4" />
      <span className="flex min-w-0 flex-col">
        {t('auto.components.TaskPage.startInChat', 'Start in chat')}
        {canStartChat ? null : (
          <span className="text-2xs text-muted-foreground">
            {t('auto.components.TaskPage.startInChatNeedsWorkspace', 'Select a workspace first')}
          </span>
        )}
      </span>
    </DropdownMenuItem>
  )
}

const MORE_BUTTON_SIZE = { xs: 'icon-xs', sm: 'icon-sm', default: 'icon' } as const

/** A start button whose menu offers a new workspace or a chat in the selected workspace; `primary` picks which one the button itself does. */
export function TaskStartSplitButton({
  source,
  label,
  ariaLabel,
  onStartWorkspace,
  primary = 'workspace',
  variant,
  size = 'sm',
  className,
  groupClassName
}: {
  source: TaskStartSource
  label: string
  ariaLabel: string
  onStartWorkspace: () => void
  primary?: 'workspace' | 'chat'
  variant?: React.ComponentProps<typeof Button>['variant']
  size?: keyof typeof MORE_BUTTON_SIZE
  /** Classes for the main button. */
  className?: string
  groupClassName?: string
}): React.JSX.Element {
  const t = useTranslate()
  const canStartChat = useCanStartTaskChat()
  const startsChat = primary === 'chat'
  const primaryLabel = startsChat
    ? t('auto.components.TaskPage.startInChat', 'Start in chat')
    : label
  return (
    <DropdownMenu modal={false}>
      <ButtonGroup className={groupClassName}>
        <Button
          type="button"
          variant={variant}
          size={size}
          disabled={startsChat && !canStartChat}
          onClick={() => {
            if (startsChat) {
              startTaskInChat(source)
            } else {
              onStartWorkspace()
            }
          }}
          className={cn('whitespace-nowrap', className)}
          aria-label={startsChat ? primaryLabel : ariaLabel}
        >
          {primaryLabel}
          <ArrowRight className="size-3.5" />
        </Button>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant={variant}
            size={MORE_BUTTON_SIZE[size]}
            aria-label={t('auto.components.TaskPage.moreStartOptions', 'More start options')}
          >
            <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
      </ButtonGroup>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onStartWorkspace}>
          <FolderKanban className="size-4" />
          {t('auto.components.TaskPage.startInWorkspace', 'Start in workspace')}
        </DropdownMenuItem>
        <TaskStartChatMenuItem source={source} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
