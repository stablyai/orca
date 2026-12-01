// An agent's `[words](item:<n>)` in its chat: the words open that item in its bot's Items tab. Outside
// a bot's chat the words stay plain, as they do in a post that can't link the item.
import type { ComponentPropsWithoutRef, ElementType, KeyboardEvent } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import { toast } from 'sonner'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { openBotItemNumber } from '@/components/bots/items/bot-item-open'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { readBots } from '@/lib/bot-catalog'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { botItemReferenceNumber } from '../../../../../shared/bots/bot-item-references'

// Hast property sanitize must let through to the span renderer.
const ITEM_PROPERTY = 'dataOrcaBotItem'

type MarkdownNode = {
  type: string
  url?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

function markItemLinks(node: MarkdownNode): void {
  for (const child of node.children ?? []) {
    const number = child.type === 'link' ? botItemReferenceNumber(child.url) : null
    if (number === null) {
      markItemLinks(child)
      continue
    }
    child.data = { hName: 'span', hProperties: { [ITEM_PROPERTY]: String(number) } }
  }
}

function openChatItem(number: number): void {
  const bot = findBotByWorkspace(readBots(), useAppStore.getState().activeWorktreeId)
  if (!bot) {
    return
  }
  void openBotItemNumber(bot, number).then((opened) => {
    if (!opened) {
      toast.info(translate('bots.deepLink.itemMissing', "That item isn't on this computer."))
    }
  })
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Item links, for a chat whose spans may draw as something else (`span`) too. */
export function createNativeChatItemLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'
  function ItemLinkSpan({
    'data-orca-bot-item': item,
    ...props
  }: SpanProps & { 'data-orca-bot-item'?: string }): React.JSX.Element {
    const number = item === undefined ? null : botItemReferenceNumber(`item:${item}`)
    if (number === null) {
      return <Span {...props} />
    }
    const open = (): void => openChatItem(number)
    return (
      <a
        role="link"
        tabIndex={0}
        className="cursor-pointer underline"
        onClick={open}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === 'Enter') {
            open()
          }
        }}
      >
        {props.children}
      </a>
    )
  }
  return {
    remarkPlugins: [() => markItemLinks],
    sanitizeAttributes: { span: [ITEM_PROPERTY] },
    components: { span: ItemLinkSpan }
  }
}
