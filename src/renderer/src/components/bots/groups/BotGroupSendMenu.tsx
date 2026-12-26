// The arrow beside a room's Send: send the draft later, or see what is waiting to go out.
import { Suspense, useRef, useState } from 'react'
import { CalendarClock, ChevronDown, Clock } from 'lucide-react'
import { toast } from 'sonner'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { scheduledPostId } from '#shared/bots/groups/bot-group-room-marks'
import {
  botItemSnoozePresetName,
  botItemSnoozePresets,
  botItemSnoozeTimeFormat
} from '#shared/bots/items/bot-item-snooze'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { readNativeChatReplyTarget } from '../../../store/native-chat/replies/native-chat-reply-target'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft
} from '../../../store/native-chat/drafts/native-chat-composer-draft-store'
import { botErrorText } from '../core/bot-presentation'

const LazyTimeDialog = lazy(() =>
  import('./BotGroupScheduleDialog').then((module) => ({ default: module.BotGroupScheduleDialog }))
)
const LazyScheduledDialog = lazy(() =>
  import('./BotGroupScheduledDialog').then((module) => ({
    default: module.BotGroupScheduledDialog
  }))
)

function timeText(at: number): string {
  return new Date(at).toLocaleString(getIntlLocale(), botItemSnoozeTimeFormat(at, Date.now()))
}

export function BotGroupSendMenu({
  group,
  threadId,
  draftScope
}: {
  group: BotGroup
  threadId: string | undefined
  draftScope: string
}): React.JSX.Element {
  const t = useTranslate()
  const [dialog, setDialog] = useState<'time' | 'scheduled' | null>(null)
  const [pending, setPending] = useState(false)
  const unconfirmed = useRef<{ key: string; postId: string } | null>(null)
  const label = t('bots.groups.schedule.menu', 'Send later')
  const scheduledLabel = t('bots.groups.schedule.open', 'Scheduled messages')
  const schedule = async (dueAt: number): Promise<void> => {
    const draft = readNativeChatComposerDraft(draftScope)
    const text = draft.text.trim()
    unconfirmed.current = scheduledPostId(
      unconfirmed.current,
      JSON.stringify([group.id, threadId, text, dueAt]),
      createNonSecureContextUuid
    )
    // Until it settles the draft is still here, so a second pick would schedule it twice.
    setPending(true)
    await callBotRpc({ hostId: group.hostId }, 'bots.groups.schedule', {
      groupId: group.id,
      threadId,
      postId: unconfirmed.current.postId,
      text,
      dueAt
    }).finally(() => setPending(false))
    unconfirmed.current = null
    clearNativeChatComposerDraftIfUnchanged(draftScope, draft)
    toast.success(
      t('bots.groups.schedule.done', 'Scheduled for {{time}}', { time: timeText(dueAt) }),
      {
        // The usual corner would cover Send.
        position: 'top-center',
        action: {
          label: t('bots.groups.schedule.view', 'View'),
          onClick: () => setDialog('scheduled')
        }
      }
    )
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={label}
            title={label}
            disabled={pending}
          >
            <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" className="w-64">
          <SendLaterItems
            draftScope={draftScope}
            onPick={(at) =>
              void schedule(at).catch((error: unknown) => toast.error(botErrorText(error)))
            }
            onPickTime={() => setDialog('time')}
          />
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setDialog('scheduled')}>
            <CalendarClock />
            {scheduledLabel}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Suspense fallback={null}>
        {dialog === 'time' ? (
          <LazyTimeDialog
            group={group}
            threadId={threadId}
            onSchedule={schedule}
            onClose={() => setDialog(null)}
          />
        ) : dialog === 'scheduled' ? (
          <LazyScheduledDialog group={group} onClose={() => setDialog(null)} />
        ) : null}
      </Suspense>
    </>
  )
}

/** Mounted only while the menu is open, so it reads the draft and the clock as they are then. */
function SendLaterItems({
  draftScope,
  onPick,
  onPickTime
}: {
  draftScope: string
  onPick: (at: number) => void
  onPickTime: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [{ draft, reply, presets }] = useState(() => ({
    draft: readNativeChatComposerDraft(draftScope),
    reply: readNativeChatReplyTarget(draftScope),
    presets: botItemSnoozePresets(Date.now())
  }))
  const textOnly =
    draft.images.length === 0 && Object.keys(draft.pastedTextFiles ?? {}).length === 0 && !reply
  const blocked = !textOnly
    ? t(
        'bots.groups.schedule.textOnly',
        'Only text can be sent later. Remove the files or the quoted reply first.'
      )
    : draft.text.trim() === ''
      ? t('bots.groups.schedule.writeFirst', 'Write a message first, then pick a time.')
      : null
  return (
    <>
      <DropdownMenuLabel>{t('bots.groups.schedule.menu', 'Send later')}</DropdownMenuLabel>
      {blocked ? <p className="px-2 pb-1.5 text-xs text-muted-foreground">{blocked}</p> : null}
      {presets.map((preset) => (
        <DropdownMenuItem
          key={preset.id}
          disabled={blocked !== null}
          onSelect={() => onPick(preset.at)}
        >
          <Clock />
          {botItemSnoozePresetName(preset, t)}
          <DropdownMenuShortcut>{timeText(preset.at)}</DropdownMenuShortcut>
        </DropdownMenuItem>
      ))}
      <DropdownMenuItem disabled={blocked !== null} onSelect={onPickTime}>
        <CalendarClock />
        {t('bots.groups.schedule.pickTime', 'Pick a time…')}
      </DropdownMenuItem>
    </>
  )
}
