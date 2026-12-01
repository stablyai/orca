// An agent's `[words](item:<n>)` in a chat whose home is a bot's or a group's: the words open that
// item (botItemPanel picks the panel). In any other chat they stay plain words: no item opens there.
import type { ComponentPropsWithoutRef, ElementType, KeyboardEvent } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import { toast } from 'sonner'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { openBotItemNumber } from '@/components/bots/items/bot-item-open'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { openBotHome, readBots } from '@/lib/bot-catalog'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import type { BotRef } from '@/lib/bot-hosts'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import { botItemReferenceNumber } from '../../../../../shared/bots/bot-item-references'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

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

/** The bot or group whose home the chat is in, on the chat's own host; null for any other chat. */
function chatHome(
  workspaceId: string | null,
  hostId: ExecutionHostId | null
): { bot: BotRef; group: boolean } | null {
  const bot = findBotByWorkspace(readBots(), workspaceId, hostId ?? undefined)
  if (bot) {
    return { bot, group: false }
  }
  const group = botOfHomeWorkspace(readBotGroups(), workspaceId)
  return group && (!hostId || group.hostId === hostId) ? { bot: group, group: true } : null
}

function openChatItem(home: { bot: BotRef; group: boolean }, number: number): void {
  void openBotItemNumber(home, number, openBotHome).then((opened) => {
    if (!opened) {
      toast.info(translate('bots.deepLink.itemMissing', "That item isn't on this computer."))
    }
  })
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Item links; `span` draws every other span (mentions, visuals). */
export function createNativeChatItemLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'
  function ItemLink({ number, children }: { number: number; children: React.ReactNode }) {
    const workspaceId = useAppStore((state) => state.activeWorktreeId)
    const hostId = useAppStore((state) => state.activeWorkspaceExecutionHostId ?? null)
    const home = chatHome(workspaceId, hostId)
    if (!home) {
      return <>{children}</>
    }
    const open = (): void => openChatItem(home, number)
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
        {children}
      </a>
    )
  }
  function ItemLinkSpan({
    'data-orca-bot-item': item,
    ...props
  }: SpanProps & { 'data-orca-bot-item'?: string }): React.JSX.Element {
    const number = item === undefined ? null : botItemReferenceNumber(`item:${item}`)
    return number === null ? (
      <Span {...props} />
    ) : (
      <ItemLink number={number}>{props.children}</ItemLink>
    )
  }
  return {
    remarkPlugins: [() => markItemLinks],
    sanitizeAttributes: { span: [ITEM_PROPERTY] },
    components: { span: ItemLinkSpan }
  }
}
