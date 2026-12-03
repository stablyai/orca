import React, { useId } from 'react'
import { ChevronDown } from 'lucide-react'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotGroupFoldMark } from '../../../../shared/bots/bot-sidebar-group-rows'
import { ROW_FOLD_STRIP_CLASS } from './BotChatRowControls'

/** A group row's fold strip: unfolds its members under it; folded, it also shows their one mark. */
export function BotGroupFoldToggle({
  groupName,
  open,
  mark,
  onToggle
}: {
  groupName: string
  open: boolean
  mark: BotGroupFoldMark
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const statusId = useId()
  const label = open
    ? t('bots.chats.fold', 'Fold {{name}}', { name: groupName })
    : t('bots.chats.unfold', 'Unfold {{name}}', { name: groupName })
  const markLabel =
    mark === 'permission'
      ? t('sidebar.cardSlot.needsYou', 'Needs you')
      : mark === 'working'
        ? t('sidebar.cardSlot.working', 'Working')
        : mark === 'unread'
          ? t('bots.chats.unread', 'Unread')
          : null
  return (
    <button
      type="button"
      className={cn(ROW_FOLD_STRIP_CLASS)}
      aria-label={label}
      aria-describedby={markLabel ? statusId : undefined}
      aria-expanded={open}
      onClick={(event) => {
        event.stopPropagation()
        onToggle()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {markLabel ? (
        <span id={statusId} className="sr-only">
          {markLabel}
        </span>
      ) : null}
      {mark === 'unread' ? (
        <span data-bot-group-mark="unread" className="flex size-3 items-center justify-center">
          <span className="size-1.5 rounded-full bg-unread" />
        </span>
      ) : mark ? (
        <span data-bot-group-mark={mark} className="flex items-center">
          <StatusIndicator status={mark} showTooltip={false} />
        </span>
      ) : null}
      <span className="flex size-4 items-center justify-center">
        {/* Always shown: the strip is a group's only way to unfold. */}
        <ChevronDown className={cn('size-3.5 transition-transform', !open && '-rotate-90')} />
      </span>
    </button>
  )
}
