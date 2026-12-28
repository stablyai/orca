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
  DropdownMenuCheckboxItem,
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

type GroupChoice = { replyMode: BotGroupReplyMode } | { briefHistory: boolean }

function replyModeValue(mode: BotGroupReplyMode): string {
  return mode.kind === 'bot' ? `bot:${mode.botId}` : mode.kind
}

export function BotGroupReplyPicker({
  group,
  bots,
  label,
  onChange,
  focusComposer
}: {
  group: BotGroup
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
    useNativeChatPickerFocusReturn(saving ? undefined : focusComposer)
  const mode = group.replyMode
  const update = async (change: GroupChoice) => {
    if (saving) {
      return
    }
    notePick()
    if ('replyMode' in change && replyModeValue(change.replyMode) === replyModeValue(mode)) {
      setOpen(false)
      return
    }
    setSaving(true)
    try {
      const result = await callBotGroupRpc<{ group: BotGroup }>(group, 'bots.groups.update', {
        groupId: group.id,
        revision: group.revision,
        ...change
      })
      // The host's bots-changed refreshes the catalog; the room takes the result now so its next send carries the new revision.
      onChange(result.group)
      if ('briefHistory' in change && change.briefHistory && !result.group.briefHistory) {
        toast.error(
          t(
            'bots.groups.briefHistoryUnsupported',
            'Update Orca on the group host to limit unread history.'
          )
        )
      }
    } catch (error) {
      toast.error(botErrorText(error))
    }
    setSaving(false)
    // Only now does focus go to the message box: an earlier Enter would still send for the old choice.
    setOpen(false)
  }
  const pick = (change: GroupChoice) => (event: Event) => {
    event.preventDefault()
    void update(change)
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
          <DropdownMenuRadioItem
            value="all"
            indicator="check"
            onSelect={pick({ replyMode: { kind: 'all' } })}
          >
            <Users className="size-5 p-0.5 text-muted-foreground" />
            {t('bots.groups.allBots', 'All bots')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem
            value="mentions"
            indicator="check"
            onSelect={pick({ replyMode: { kind: 'mentions' } })}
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
              onSelect={pick({ replyMode: { kind: 'bot', botId: bot.id } })}
            >
              <BotAvatar bot={bot} className="size-5" />
              <span className="truncate" title={bot.name}>
                {bot.name}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={group.briefHistory ?? false}
          onSelect={pick({ briefHistory: !group.briefHistory })}
        >
          <span>
            {t('bots.groups.briefHistory', 'Limit unread history')}
            <span className="block text-2xs text-muted-foreground">
              {t(
                'bots.groups.briefHistoryHint',
                'Each bot in this group gets up to 8 recent messages, capped at 4,000 characters.'
              )}
            </span>
          </span>
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
