// An item's Activity lines for its linked automations: "<agent> set wait <name>", and how each ended
// with a link to the chat its run woke. Never what the run did: that chat says so.
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../../shared/bot-types'
import { automationWaitLabel } from '../../../../../../shared/automations/automation-wait-label'
import {
  itemWaitEndedText,
  itemWaitSetText
} from '../../../../../../shared/automations/item-wait-copy'
import type {
  ItemWaitEnded,
  ItemWaitFacts
} from '../../../../../../shared/automations/item-wait-events'
import { sayAutomationRun } from '../../../native-chat/automation-run/automation-run-wording'
import { openBotSession } from '../../chats/bot-session-open'
import { useBotItemLinkOpened } from '../links/bot-item-link-opened'

const NAME_SLOT = '\u0000'
const NAME = 'font-medium text-foreground/80'

/** The sentence with its slot replaced by the bold label. */
function Named({ text, label }: { text: string; label: string }): React.JSX.Element {
  const [before = '', after = ''] = text.split(NAME_SLOT)
  return (
    <>
      {before}
      <b className={NAME}>{label}</b>
      {after}
    </>
  )
}

export function ItemWaitSetLine({
  by,
  automations
}: {
  by: React.ReactNode
  automations: readonly ItemWaitFacts[]
}): React.JSX.Element {
  const t = useTranslate()
  const label = automations.map((facts) => automationWaitLabel(facts, t, 'activity')).join(', ')
  return (
    <>
      {by} <Named text={itemWaitSetText(NAME_SLOT, t)} label={label} />
    </>
  )
}

export function ItemWaitEndedLine({
  bot,
  ended
}: {
  bot: Bot
  ended: ItemWaitEnded
}): React.JSX.Element {
  const t = useTranslate()
  const onLinkOpened = useBotItemLinkOpened()
  const text = itemWaitEndedText(ended, NAME_SLOT, t, sayAutomationRun(t))
  const { chatId } = ended
  return (
    <>
      <Named text={text} label={automationWaitLabel(ended, t, 'activity')} />
      {chatId ? (
        <>
          {' · '}
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={() => {
              openBotSession(bot, chatId)
              onLinkOpened?.()
            }}
          >
            {t('bots.items.activity.openChat', 'Open chat')}
          </button>
        </>
      ) : null}
    </>
  )
}
