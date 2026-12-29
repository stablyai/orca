import { createContext, useCallback, useContext } from 'react'
import type { JSONContent } from '@tiptap/react'
import type { Bot } from '#shared/bot-types'
import type { BotItem } from '#shared/bots/items/bot-items'
import { showBotItem } from '@/components/bots/items/list/use-bot-items'
import { translate } from '@/i18n/i18n'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { useNativeChatViewGuard } from '../pane/ownership/native-chat-view-memory'

export const BotItemChatContext = createContext<Bot | null>(null)
export const ITEM_NODE = 'nativeChatBotItem'

export function itemReference(bot: BotRef, item: BotItem) {
  return {
    owner: botRefKey(bot),
    uid: item.uid,
    number: item.number,
    title: item.title,
    after: item.lastEventId,
    token: `Item #${item.number}`
  }
}

export function itemReferences(doc: JSONContent | undefined): JSONContent[] {
  return doc?.type === ITEM_NODE ? [doc] : (doc?.content?.flatMap(itemReferences) ?? [])
}

/** Check the bot owner's access again on send. Never put a title or Activity text in the prompt. */
async function itemReferenceContext(bot: Bot | null, nodes: JSONContent[]): Promise<string | null> {
  if (!bot || bot.shareViewer) {
    return null
  }
  const lookups = new Map<string, string>()
  for (const { attrs } of nodes) {
    if (
      !attrs ||
      attrs.owner !== botRefKey(bot) ||
      !Number.isSafeInteger(attrs.number) ||
      attrs.number < 1 ||
      lookups.has(attrs.uid) ||
      typeof attrs.uid !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(attrs.uid)
    ) {
      return null
    }
    const { item } = await showBotItem(bot, attrs.uid, { after: attrs.after })
    if (
      item.uid !== attrs.uid ||
      item.owner.botId !== bot.id ||
      item.number !== attrs.number ||
      item.title !== attrs.title ||
      item.people?.length ||
      attrs.token !== itemReference(bot, item).token
    ) {
      return null
    }
    lookups.set(item.uid, `#${item.number}: \`orca bot item show ${item.uid}\``)
  }
  return `\n\n[Referenced items and activity (read only, reply in this chat)\n${[...lookups.values()].join('\n')}]`
}

export function useBotItemReferenceCheck() {
  const bot = useContext(BotItemChatContext)
  const [checkingItems, setChecking, busy] = useNativeChatViewGuard(
    bot ? 'item-references' : undefined,
    false
  )
  const checkItems = useCallback(
    async (
      items: JSONContent[],
      command: boolean,
      transport: Pick<NativeChatStructuredComposerTransport, 'onError' | 'capturePresentation'>,
      sameDraft: () => boolean
    ) => {
      if (command) {
        transport.onError(
          translate('bots.items.referenceCommand', 'Remove item references before using a command.')
        )
        return null
      }
      if (busy()) {
        return null
      }
      const isCurrent = transport.capturePresentation()
      setChecking(true)
      const context = await itemReferenceContext(bot, items)
        .catch(() => null)
        .finally(() => setChecking(false))
      if (!isCurrent() || !sameDraft()) {
        return null
      }
      if (!context) {
        transport.onError(
          translate(
            'bots.items.referenceUnavailable',
            'An item is unavailable in this chat. Remove its reference and try again.'
          )
        )
      }
      return context
    },
    [bot, busy, setChecking]
  )
  return { checkingItems, checkItems }
}
