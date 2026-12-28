import { botErrorText } from '../core/bot-presentation'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatPickerFocusReturn } from '@/components/native-chat/composer/focus/native-chat-picker-focus-return'
import { useState } from 'react'
import { AtSign, ChevronDown, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup, BotGroupReplyMode } from '../../../../../shared/bots/groups/bot-group'
import { toast } from 'sonner'
import { BotAvatar } from '../avatars/BotAvatar'

function replyModeValue(mode: BotGroupReplyMode): string {
  return mode.kind === 'bot' ? `bot:${mode.botId}` : mode.kind
}

export function BotGroupReplyPicker({
  group,
  threadId,
  bots,
  label,
  onChange,
  focusComposer
}: {
  group: BotGroup
  /** The thread it sits in, whose own choice it changes. */
  threadId: string | undefined
  bots: readonly Bot[]
  label: string
  onChange: (group: BotGroup) => void
  /** Where focus lands after a pick; see `useNativeChatPickerFocusReturn`. */
  focusComposer?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const { triggerRef, notePick, onInteractOutside, onCloseAutoFocus } =
    useNativeChatPickerFocusReturn(focusComposer)
  const mode = group.replyMode
  const choose = async (replyMode: BotGroupReplyMode) => {
    if (saving) {
      return
    }
    notePick()
    if (replyModeValue(replyMode) === replyModeValue(mode)) {
      setOpen(false)
      return
    }
    setSaving(true)
    try {
      const result = await callBotGroupRpc<{ group: BotGroup }>(group, 'bots.groups.update', {
        groupId: group.id,
        revision: group.revision,
        threadId,
        replyMode
      })
      // The host's bots-changed refreshes the catalog; the room takes the result now so its next send carries the new revision.
      onChange(result.group)
    } catch (error) {
      toast.error(botErrorText(error))
    }
    setSaving(false)
    // Only now does focus go to the message box: an earlier Enter would still send for the old choice.
    setOpen(false)
  }
  const pick = (replyMode: BotGroupReplyMode) => (event: Event) => {
    event.preventDefault()
    void choose(replyMode)
  }
  return (
    <DropdownMenu open={open} onOpenChange={(next) => setOpen(next && !saving)}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          variant="ghost"
          size="xs"
          aria-disabled={saving}
          aria-busy={saving}
          aria-label={t('bots.groups.repliesValue', 'Replies: {{value0}}', {
            value0: label
          })}
          className="max-w-64"
        >
          <span className="text-chat-foreground-faint">
            {t('bots.groups.repliesPrefix', 'Replies:')}
          </span>
          <span className="truncate text-chat-foreground" title={label}>
            {label}
          </span>
          {saving ? (
            <span className="inline-flex shrink-0 transition-opacity delay-200 duration-0 starting:opacity-0">
              <LoadingSpinner className="size-3" />
            </span>
          ) : (
            <ChevronDown className="size-3" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        collisionPadding={8}
        className="w-64 max-w-[calc(100vw-1rem)]"
        onInteractOutside={onInteractOutside}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DropdownMenuLabel>
          {t('bots.groups.whoAnswers', 'Who replies by default')}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={replyModeValue(mode)}>
          <DropdownMenuRadioItem value="all" indicator="check" onSelect={pick({ kind: 'all' })}>
            <Users className="size-5 p-0.5 text-muted-foreground" />
            {t('bots.groups.allBots', 'All bots')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem
            value="mentions"
            indicator="check"
            onSelect={pick({ kind: 'mentions' })}
          >
            <AtSign className="size-5 p-0.5 text-muted-foreground" />
            {t('bots.groups.onlyWhenMentioned', 'Only when mentioned')}
          </DropdownMenuRadioItem>
          {bots.length ? <DropdownMenuSeparator /> : null}
          {bots.map((bot) => (
            <DropdownMenuRadioItem
              key={bot.id}
              value={`bot:${bot.id}`}
              textValue={bot.name}
              indicator="check"
              onSelect={pick({ kind: 'bot', botId: bot.id })}
            >
              <BotAvatar bot={bot} className="size-5" />
              <span className="truncate" title={bot.name}>
                {bot.name}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
