import { createContext, useCallback, useContext, useLayoutEffect } from 'react'
import type { JSONContent } from '@tiptap/react'
import type { Bot } from '#shared/bot-types'
import type { BotItem } from '#shared/bots/items/bot-items'
import type { AgentJournalBotMessageFields } from '#shared/agent-session/journal/agent-journal-bot-message-fields'
import { AGENT_SESSION_SEND_BOT_ITEM_REFS } from '#shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { SendBotItemRefs } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { showBotItem } from '@/components/bots/items/list/use-bot-items'
import { translate } from '@/i18n/i18n'
import { botRefKey, botTarget, type BotRef } from '@/lib/bot-hosts'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { unavailableNativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-saved-form'
import {
  promptLeafString,
  withoutPromptChips
} from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import type { NativeChatComposerProps } from '../composer/native-chat-composer-types'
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

/** Only a host that can deliver the exact references may accept the question. */
async function checkedItemRefs(bot: Bot | null, nodes: JSONContent[]) {
  if (
    !bot ||
    bot.shareViewer ||
    !(await structuredAgentSessionHostSupports(botTarget(bot), AGENT_SESSION_SEND_BOT_ITEM_REFS))
  ) {
    return null
  }
  const refs = SendBotItemRefs.parse(
    nodes.map(({ attrs }) => ({ number: attrs?.number, uid: attrs?.uid }))
  )
  const seen = new Set<string>()
  for (const [index, { number, uid }] of refs.entries()) {
    const attrs = nodes[index]?.attrs
    if (attrs?.owner !== botRefKey(bot) || seen.has(uid)) {
      return null
    }
    const { item } = await showBotItem(bot, uid, { after: attrs.after })
    if (
      item.uid !== uid ||
      item.owner.botId !== bot.id ||
      item.number !== number ||
      item.title !== attrs.title ||
      item.people?.length ||
      attrs.token !== itemReference(bot, item).token
    ) {
      return null
    }
    seen.add(uid)
  }
  return refs
}

function promptNodeText(node: JSONContent): string {
  return node.content
    ? node.content.map(promptNodeText).join(node.type === 'doc' ? '\n' : '')
    : promptLeafString(node.type, node.attrs, node.text)
}

/** Keep the newer pick. Only remove matching item nodes from the returning message. */
function returnedItemDraft(
  scope: string,
  submitted: ReturnType<typeof readNativeChatComposerDraft>
) {
  const held = itemReferences(readNativeChatComposerDraft(scope).document)
  if (!submitted.document || !held.length) {
    return submitted
  }
  const repeated = new Set(
    itemReferences(submitted.document).filter(
      ({ attrs }) =>
        attrs &&
        held.some(
          ({ attrs: current }) => current?.owner === attrs.owner && current?.uid === attrs.uid
        )
    )
  )
  if (!repeated.size) {
    return submitted
  }
  const document = withoutPromptChips(submitted.document, (node) => !!node && repeated.has(node))
  return { ...submitted, document, text: promptNodeText(document) }
}

export function botItemSendFields(
  refs: AgentJournalBotMessageFields['botItemRefs'],
  scope: string,
  submitted: ReturnType<typeof readNativeChatComposerDraft>,
  returnReply: () => void
) {
  if (!refs) {
    return {}
  }
  return {
    botItems: {
      refs,
      restore(expiredImages?: ReadonlySet<number>) {
        returnReply()
        const draft = returnedItemDraft(scope, submitted)
        const images = expiredImages?.size
          ? draft.images.map((image, index) =>
              expiredImages.has(index) ? unavailableNativeChatComposerDraftImage(image) : image
            )
          : draft.images
        return appendToNativeChatComposerDraft(
          scope,
          { ...draft, images },
          submitted.owner,
          undefined,
          true
        )
      }
    }
  }
}

export function reportItemCommand(
  transport: Pick<NativeChatStructuredComposerTransport, 'onError'>
) {
  transport.onError(
    translate('bots.items.referenceCommand', 'Remove item references before using a command.')
  )
}

export function useBotItemReferenceCheck({
  draftScopeKey,
  disabled,
  editSession,
  structuredTransport
}: Pick<NativeChatComposerProps, 'editSession' | 'structuredTransport'> & {
  draftScopeKey: string
  disabled: boolean
}) {
  const scope =
    !disabled &&
    !editSession &&
    structuredTransport &&
    structuredTransport.sendBlockedReason === undefined
      ? draftScopeKey
      : undefined
  const bot = useContext(BotItemChatContext)
  const owner = bot && !bot.shareViewer ? botRefKey(bot) : null
  const [pending, setPending, read] = useNativeChatViewGuard<{
    owner: string | null
    scope: string
    current: () => boolean
  } | null>(bot ? 'item-references' : undefined, null)
  useLayoutEffect(() => {
    if (!pending) {
      return
    }
    // Replacing a reference can leave the visible text unchanged.
    const releaseIfStale = () => {
      if (
        read() === pending &&
        (pending.owner !== owner || pending.scope !== scope || !pending.current())
      ) {
        setPending(null)
      }
    }
    releaseIfStale()
    return subscribeToNativeChatComposerDraft(pending.scope, releaseIfStale)
  }, [owner, scope, pending, read, setPending])

  const checkItems = useCallback(
    async (
      items: JSONContent[],
      command: boolean,
      transport: Pick<NativeChatStructuredComposerTransport, 'onError' | 'capturePresentation'>,
      sameDraft: () => boolean
    ) => {
      if (command) {
        reportItemCommand(transport)
        return null
      }
      if (scope === undefined || read()?.current()) {
        return null
      }
      const isCurrent = transport.capturePresentation()
      const check = { owner, scope, current: () => sameDraft() && isCurrent() }
      setPending(check)
      const context = await checkedItemRefs(bot, items).catch(() => null)
      if (read() !== check) {
        return null
      }
      setPending(null)
      if (!check.current()) {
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
    [bot, owner, scope, read, setPending]
  )
  return { checkingItems: pending !== null, checkItems }
}
