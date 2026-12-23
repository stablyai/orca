// The item header's title: a heading, or an inline field when the owner can rename it.
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BOT_ITEM_LIMITS,
  formatBotItemNumber,
  type BotItem
} from '../../../../../shared/bots/items/bot-items'
import { BOTS_ITEM_EDIT_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { botErrorMessage } from '../bot-presentation'
import { botHostTakes } from '../hosts/bot-host-capability'

const TITLE_CLASS =
  'line-clamp-2 break-words text-[15px] font-semibold leading-[21px] text-foreground [@media(max-height:620px)]:line-clamp-1'

export function BotItemTitle({
  bot,
  item,
  deleted
}: {
  bot: Bot
  item: BotItem
  deleted: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const editable = !deleted && botHostTakes(bot, BOTS_ITEM_EDIT_CAPABILITY)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(item.title)
  const [saving, setSaving] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!editing) {
      setDraft(item.title)
    }
  }, [editing, item.title])
  useEffect(() => {
    if (editing) {
      input.current?.focus()
      input.current?.select()
    }
  }, [editing])

  const number = (
    <span className="font-normal tabular-nums text-muted-foreground">
      {formatBotItemNumber(item.number)}
    </span>
  )

  const commit = (): void => {
    if (saving) {
      return
    }
    const next = draft.trim()
    if (!next) {
      toast.error(t('bots.items.view.titleRequired', 'An item needs a title.'))
      return
    }
    if (next === item.title) {
      setEditing(false)
      return
    }
    setSaving(true)
    void callBotRpc(bot, 'bots.items.owner.edit', {
      botId: bot.id,
      item: item.uid,
      title: next,
      expectedVersion: item.version
    })
      .then(() => setEditing(false))
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setSaving(false))
  }

  if (!editing) {
    return (
      <h2 data-bot-item-title="" title={item.title} className={TITLE_CLASS}>
        {number}{' '}
        {editable ? (
          <button
            type="button"
            className="inline text-left hover:underline"
            aria-label={t('bots.items.view.renameTitle', 'Rename item')}
            onClick={() => setEditing(true)}
          >
            {item.title}
          </button>
        ) : (
          item.title
        )}
      </h2>
    )
  }

  return (
    <h2
      data-bot-item-title=""
      className="flex min-w-0 items-baseline gap-1 text-[15px] font-semibold leading-[21px] text-foreground"
    >
      {number}
      <Input
        ref={input}
        surface="inline"
        aria-label={t('bots.items.view.renameTitle', 'Rename item')}
        value={draft}
        maxLength={BOT_ITEM_LIMITS.title}
        readOnly={saving}
        className="h-[21px] min-w-0 flex-1 text-[15px] font-semibold leading-[21px] md:text-[15px]"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (!saving) {
            commit()
          }
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (!saving) {
              setDraft(item.title)
              setEditing(false)
            }
          }
        }}
      />
    </h2>
  )
}
