// An agent's `[words](item:<n>)` in a chat whose home is a bot's or a group's: the words open that
// item (botItemPanel picks the panel). In any other chat they stay plain words: no item opens there.
// `[words](chat:<id>)` opens that chat of the same bot; outside a bot's chats it stays plain words.
import {
  createContext,
  useContext,
  type ComponentPropsWithoutRef,
  type ElementType,
  type KeyboardEvent
} from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import {
  openBotItemNumber,
  runBotItemLinkOpen,
  type BotItemLinkHome
} from '@/components/bots/items/opening/bot-item-open'
import { openBotChatLink } from '@/components/bots/chats/bot-chat-link-open'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { useBotsEnabled } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { sayBotItemNotOpened } from '@/lib/bot-link-open-feedback'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botChatReferenceId } from '../../../../../shared/bots/chats/bot-chat-references'
import { botOfHomeWorkspace } from '../../../../../shared/bots/workspaces/bot-homes'
import { botItemReferenceNumber } from '../../../../../shared/bots/items/bot-item-references'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'

// Hast properties sanitize must let through to the span renderer.
const ITEM_PROPERTY = 'dataOrcaBotItem'
const CHAT_PROPERTY = 'dataOrcaBotChat'

type MarkdownNode = {
  type: string
  url?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

function markItemLinks(node: MarkdownNode): void {
  for (const child of node.children ?? []) {
    const number = child.type === 'link' ? botItemReferenceNumber(child.url) : null
    const chat = child.type === 'link' ? botChatReferenceId(child.url) : null
    if (number !== null) {
      child.data = { hName: 'span', hProperties: { [ITEM_PROPERTY]: String(number) } }
    } else if (chat !== null) {
      child.data = { hName: 'span', hProperties: { [CHAT_PROPERTY]: chat } }
    } else {
      markItemLinks(child)
    }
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

function LinkWords({ open, children }: { open: () => void; children: React.ReactNode }) {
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

/** A chat link opens a chat of the bot whose chat it's in; a group room has no chats of its own. */
function ChatLink({ chatId, children }: { chatId: string; children: React.ReactNode }) {
  const activityBot = useContext(ActivityItemLinkBotContext)
  const owner = useNativeChatVisualOwner()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId', (activeWorktreeId) =>
    activityBot || owner ? null : activeWorktreeId
  )
  const chatBot = useBotForChat(owner, activeWorktreeId)
  const bot = activityBot ?? chatBot
  if (!bot) {
    return <>{children}</>
  }
  return <LinkWords open={() => void openBotChatLink(bot, chatId)}>{children}</LinkWords>
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Item and chat links; `span` draws every other span (mentions, visuals). */
export function createNativeChatItemLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'
  function ItemLink({ number, children }: { number: number; children: React.ReactNode }) {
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
      <LinkWords open={() => openChatItem(home, number, activityBot ?? undefined)}>
        {children}
      </LinkWords>
    )
  }
  function ItemLinkSpan({
    node: _node,
    'data-orca-bot-item': item,
    'data-orca-bot-chat': chat,
    ...props
  }: SpanProps & {
    'data-orca-bot-item'?: string
    'data-orca-bot-chat'?: string
  }): React.JSX.Element {
    const number = item === undefined ? null : botItemReferenceNumber(`item:${item}`)
    const chatId = chat === undefined ? null : botChatReferenceId(`chat:${chat}`)
    if (number !== null) {
      return <ItemLink number={number}>{props.children}</ItemLink>
    }
    return chatId === null ? (
      <Span {...props} />
    ) : (
      <ChatLink chatId={chatId}>{props.children}</ChatLink>
    )
  }
  return {
    remarkPlugins: [() => markItemLinks],
    sanitizeAttributes: { span: [ITEM_PROPERTY, CHAT_PROPERTY] },
    components: { span: ItemLinkSpan }
  }
}
