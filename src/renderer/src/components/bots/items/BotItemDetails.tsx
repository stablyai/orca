// The item's details under its header, on one left edge with one label style: the description
// (clamped), the closing note, what done means and the links.
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { BotItemClampedText } from './BotItemClampedText'
import { BotItemCloseNote } from './BotItemCloseNote'
import { BotItemLinks } from './BotItemLinks'

export function BotItemDetails({
  bot,
  item,
  chat,
  linksRef,
  onToggleDescription
}: {
  bot: Bot
  item: BotItem
  chat: string
  /** The Links block, for the header's "N links" jump. */
  linksRef: React.Ref<HTMLElement>
  /** Before the description opens or closes. */
  onToggleDescription: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {item.description ? (
        <BotItemClampedText
          text={item.description}
          clampClassName="max-h-[57px]"
          onToggle={onToggleDescription}
        />
      ) : null}
      {(item.status === 'canceled' || item.status === 'done') && item.closeNote ? (
        <BotItemBlock label={t('bots.items.view.closingNote', 'Closing note')}>
          <BotItemCloseNote item={item} />
        </BotItemBlock>
      ) : null}
      {item.doneMeans ? (
        <BotItemBlock label={t('bots.items.view.doneWhen', 'Done when')}>
          <p className="text-[13px] leading-[19px] text-foreground [overflow-wrap:anywhere]">
            {item.doneMeans}
          </p>
        </BotItemBlock>
      ) : null}
      <BotItemLinks ref={linksRef} bot={bot} links={item.links} chat={chat} />
    </>
  )
}

/** A body block under the item's one label style. */
function BotItemBlock({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section>
      <h3 className="mb-1 text-xs text-muted-foreground">{label}</h3>
      {children}
    </section>
  )
}
