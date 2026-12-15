// What an agent saved, as a quiet receipt in its chat: a caption ("Created 4 automations"), then one row
// per automation drawn as the bot's right-side Automations list draws it (same mark, same paused look).
// A row opens its automation; changing it (Run now, Pause, Edit) lives on the Automations page.
import { ArrowUpRight, CalendarClock, Zap } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openBotAutomation } from '@/components/bots/bot-automation-open'
import { botAutomationWhen } from '@/components/bots/bot-automation-when'
import { BotRowStateIcon } from '@/components/bots/BotPanelRow'
import { ICON, paused } from '@/components/bots/bot-automation-row-controls'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { hasAutomationSchedule } from '../../../../../shared/automation-event-triggers'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'

type AutomationSaved = NonNullable<NativeChatMessage['automationSaved']>

/** One saved automation, with the transcript message it came from (find and scroll name it by id). */
export type NativeChatReceiptItem = {
  messageId?: string
  saved: AutomationSaved
}

function useCaption(items: readonly NativeChatReceiptItem[]): string {
  const t = useTranslate()
  const count = items.length
  const changes = new Set(items.map((item) => item.saved.change ?? 'created'))
  if (changes.size > 1) {
    return t('components.native-chat.automationSaved.groupSaved', 'Saved {{count}} automations', {
      count,
      defaultValue_one: 'Saved automation'
    })
  }
  return changes.has('updated')
    ? t('components.native-chat.automationSaved.groupUpdated', 'Updated {{count}} automations', {
        count,
        defaultValue_one: 'Updated automation'
      })
    : t('components.native-chat.automationSaved.groupCreated', 'Created {{count}} automations', {
        count,
        defaultValue_one: 'Created automation'
      })
}

function ReceiptRow({ item }: { item: NativeChatReceiptItem }): React.JSX.Element {
  const t = useTranslate()
  const owner = useNativeChatVisualOwner()
  const { automation } = item.saved
  const when = botAutomationWhen(automation)
  const isPaused = !automation.enabled
  const meta = isPaused
    ? t('components.native-chat.automationSaved.pausedWhen', 'Paused · {{when}}', { when })
    : when
  const kind = hasAutomationSchedule(automation) ? (
    <CalendarClock className={ICON} />
  ) : (
    <Zap className={ICON} />
  )
  return (
    <li data-native-chat-message-id={item.messageId}>
      <button
        type="button"
        className="group/receipt flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        title={automation.name}
        onClick={() =>
          openBotAutomation(
            getRuntimeTargetHostId(owner?.target ?? { kind: 'local' }),
            automation.id,
            null
          )
        }
      >
        <span
          className={cn(
            'flex h-5 w-4 shrink-0 items-center justify-center',
            isPaused && 'opacity-60'
          )}
        >
          <BotRowStateIcon state={isPaused ? paused(t) : null} kind={kind} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              'truncate text-sm leading-5 font-medium',
              isPaused ? 'text-chat-foreground-faint' : 'text-chat-foreground'
            )}
          >
            {automation.name}
          </span>
          <span className="truncate text-xs leading-4 text-chat-foreground-faint">{meta}</span>
        </span>
        <ArrowUpRight
          aria-hidden
          className="mt-0.75 size-3.5 shrink-0 text-chat-foreground-faint opacity-0 transition-opacity group-hover/receipt:opacity-100 group-focus-visible/receipt:opacity-100"
        />
      </button>
    </li>
  )
}

/** The receipt for automations saved one after another in a chat; a lone one is a receipt of one. */
export function NativeChatAutomationReceipt({
  items
}: {
  items: readonly NativeChatReceiptItem[]
}): React.JSX.Element {
  useTranslation()
  const caption = useCaption(items)
  return (
    <div className="-mx-2 max-w-120 font-sans">
      <p className="px-2 text-xs leading-5 text-chat-foreground-faint">{caption}</p>
      <ul aria-label={caption} className="flex flex-col">
        {items.map((item) => (
          <ReceiptRow key={item.saved.automation.id + (item.messageId ?? '')} item={item} />
        ))}
      </ul>
    </div>
  )
}
