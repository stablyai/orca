// An agent's `[words](item:<n>)` in a chat whose home is a bot's or a group's: the words open that
// item (botItemPanel picks the panel). In any other chat they stay plain words: no item opens there.
import { createContext, useContext, type ComponentPropsWithoutRef, type ElementType } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import {
  openBotItemNumber,
  runBotItemLinkOpen,
  type BotItemLinkHome
} from '@/components/bots/items/bot-item-open'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { useBotsEnabled } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { sayBotItemNotOpened } from '@/lib/bot-link-open-feedback'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botOfHomeWorkspace } from '../../../../../shared/bots/workspaces/bot-homes'
import { botItemReferenceNumber } from '../../../../../shared/bots/items/bot-item-references'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { linkText } from '../links/references/native-chat-link-text'
import { NativeChatItemPill } from '../links/references/NativeChatItemPill'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'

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

/** The group whose room the chat is in, on the chat's own host; null for any other chat. */
function chatGroup(
  groups: readonly BotGroup[],
  workspaceId: string | null,
  hostId: ExecutionHostId | undefined
): BotGroup | null {
  const onHost = hostId ? groups.filter((group) => group.hostId === hostId) : groups
  return botOfHomeWorkspace(onHost, workspaceId)
}

// Activity floats over an unrelated workspace, even when the item belongs to another computer.
export const ActivityItemLinkBotContext = createContext<Bot | null>(null)

function openChatItem(home: BotItemLinkHome, number: number, always?: Bot): void {
  void runBotItemLinkOpen(
    [home.bot.hostId, home.bot.id, 'item', number],
    async (signal, openPage) =>
      sayBotItemNotOpened(
        await openBotItemNumber(home, number, openPage, { signal, always }),
        home.bot.hostId
      )
  )
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Item links; `span` draws every other span (mentions, visuals). */
export function createNativeChatItemLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'
  function ItemLink({
    number,
    text,
    children
  }: {
    number: number
    text: string
    children: React.ReactNode
  }) {
    const activityBot = useContext(ActivityItemLinkBotContext)
    const owner = useNativeChatVisualOwner()
    const activeWorktreeId = useAppStoreKey('activeWorktreeId', (activeWorktreeId) =>
      activityBot || owner ? null : activeWorktreeId
    )
    const workspaceId = owner?.worktreeId ?? activeWorktreeId
    const chatBot = useBotForChat(owner, activeWorktreeId)
    const bot = activityBot ?? chatBot
    // Only a folder workspace can be a group's room, so no other chat reads the list; subscribed,
    // so a link drawn before it loads becomes one when it does.
    const rooms = useBotsEnabled() && parseWorkspaceKey(workspaceId ?? '')?.type === 'folder'
    const group = chatGroup(
      useBotGroups(rooms),
      workspaceId,
      owner ? getRuntimeTargetHostId(owner.target) : undefined
    )
    const home: BotItemLinkHome | null = bot
      ? { bot, group: false }
      : group
        ? { bot: group, group: true }
        : null
    if (!home) {
      return <>{children}</>
    }
    return (
      <NativeChatItemPill
        home={home.bot}
        number={number}
        text={text}
        onOpen={() => openChatItem(home, number, activityBot ?? undefined)}
      >
        {children}
      </NativeChatItemPill>
    )
  }
  function ItemLinkSpan({
    node,
    'data-orca-bot-item': item,
    ...props
  }: SpanProps & { 'data-orca-bot-item'?: string }): React.JSX.Element {
    const number = item === undefined ? null : botItemReferenceNumber(`item:${item}`)
    return number === null ? (
      <Span {...props} />
    ) : (
      <ItemLink number={number} text={linkText(node)}>
        {props.children}
      </ItemLink>
    )
  }
  return {
    remarkPlugins: [() => markItemLinks],
    sanitizeAttributes: { span: [ITEM_PROPERTY] },
    components: { span: ItemLinkSpan }
  }
}
