import { Info } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import type { BotGroupMessage } from '../../../../shared/bots/bot-group'
import { NativeChatMarkdown } from '../native-chat/markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../native-chat/markdown/code/NativeChatCodeBlock'

/** Display-only notice posted into a bot group by an authorized local script (#72294). */
export function BotGroupNoticeRow({ message }: { message: BotGroupMessage }): React.JSX.Element {
  const t = useTranslate()
  const label =
    (message.author.kind === 'notice' ? message.author.label : undefined) ??
    t('bots.groups.localAutomationLabel', 'Local automation')
  const time = new Date(message.createdAt).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit'
  })

  return (
    <div
      data-group-notice={message.id}
      className="rounded-md border border-border bg-muted/20 px-3 py-2.5 text-sm text-chat-foreground"
    >
      <div className="mb-1 flex items-center justify-between gap-2 text-xs text-chat-foreground-faint">
        <span className="flex min-w-0 items-center gap-1.5">
          <Info aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate font-medium">{label}</span>
        </span>
        <span className="shrink-0 tabular-nums">{time}</span>
      </div>
      <NativeChatMarkdown
        rowKey={`group-notice:${message.id}`}
        content={message.text}
        renderCodeBlock={NativeChatCodeBlock}
        className="text-sm text-chat-foreground"
      />
    </div>
  )
}

/** Owner toggle granting or revoking local script display-only notices for a bot group (#72294). */
export function BotGroupLocalNoticesField({
  checked,
  disabled,
  onCheckedChange
}: {
  checked: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2">
      <div className="min-w-0">
        <Label htmlFor="bot-group-local-notices">
          {t('bots.groups.allowLocalNotices', 'Allow local script notices')}
        </Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.groups.allowLocalNoticesHelp',
            'Let authorized local scripts post display-only notices here without waking bots.'
          )}
        </p>
      </div>
      <Switch
        id="bot-group-local-notices"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </div>
  )
}
