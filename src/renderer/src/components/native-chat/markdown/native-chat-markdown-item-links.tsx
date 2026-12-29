// An agent's `[words](item:<n>)` in a chat whose home is a bot's or a group's: the words open that
// item (botItemPanel picks the panel). In any other chat they stay plain words: no item opens there.
// An `orca://bot/<id>?botItem=<n>` link names its own bot, so it opens from any chat.
// Likewise the exact links Orca gives a bot to its owner's settings (bot-work-intro.ts).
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
import { openBotSettings, openBotWorkSettings } from '@/lib/bots/settings/bot-settings-open'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { useBotsEnabled } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { openBotItemLink } from '@/lib/bot-item-link-opener'
import { sayBotItemNotOpened } from '@/lib/bot-link-open-feedback'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botOfHomeWorkspace } from '../../../../../shared/bots/workspaces/bot-homes'
import { formatBotDeepLink, parseBotDeepLink } from '#shared/bot-deep-link'
import { botItemReferenceNumber } from '../../../../../shared/bots/items/bot-item-references'
import {
  BOT_WORK_TOPICS,
  botWorkTopicOfLink,
  type BotWorkTopic
} from '#shared/bots/settings/bot-work-intro'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'

// Hast property sanitize must let through to the span renderer.
const ITEM_PROPERTY = 'dataOrcaBotItem'
const WORK_SETTINGS_PROPERTY = 'dataOrcaBotWorkSettings'

type MarkdownNode = {
  type: string
  url?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

function botItemLink(url: string | undefined) {
  const link = url?.startsWith('orca://bot/') ? parseBotDeepLink(url) : null
  return link?.botItem === undefined ? null : { ...link, botItem: link.botItem }
}

function markItemLinks(node: MarkdownNode): void {
  for (const child of node.children ?? []) {
    const number = child.type === 'link' ? botItemReferenceNumber(child.url) : null
    const topic = child.type === 'link' ? botWorkTopicOfLink(child.url) : null
    if (topic) {
      child.data = { hName: 'span', hProperties: { [WORK_SETTINGS_PROPERTY]: topic } }
      continue
    }
    const link = number === null && child.type === 'link' ? botItemLink(child.url) : null
    if (link) {
      child.data = { hName: 'span', hProperties: { [ITEM_PROPERTY]: formatBotDeepLink(link) } }
      continue
    }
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

function WordsLink({
  onOpen,
  children
}: {
  onOpen: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <a
      role="link"
      tabIndex={0}
      className="cursor-pointer underline"
      onClick={onOpen}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === 'Enter') {
          onOpen()
        }
      }}
    >
      {children}
    </a>
  )
}

/** Plain words outside the owner's own bot's chat, where these settings aren't the reader's. */
function WorkSettingsLink({ topic, children }: { topic: BotWorkTopic; children: React.ReactNode }) {
  const owner = useNativeChatVisualOwner()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId', (id) => (owner ? null : id))
  const chatBot = useBotForChat(owner, activeWorktreeId)
  const bot = useContext(ActivityItemLinkBotContext) ?? chatBot
  if (!bot || bot.shareViewer) {
    return <>{children}</>
  }
  return (
    <WordsLink
      onOpen={() =>
        // The row that decides: the bot's own answer, else its computer's default. A browser's Settings
        // has no Bots page, but the bot's own settings hold the same rows.
        bot[topic] !== undefined || isPairedWebClientWindow()
          ? openBotSettings(bot, topic)
          : openBotWorkSettings(bot.hostId, topic)
      }
    >
      {children}
    </WordsLink>
  )
}

function BotItemLink({ url, children }: { url: string; children: React.ReactNode }) {
  const link = botItemLink(url)
  if (!useBotsEnabled() || !link) {
    return <>{children}</>
  }
  return <WordsLink onOpen={() => openBotItemLink(link)}>{children}</WordsLink>
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Item links; `span` draws every other span (mentions, visuals). */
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
      <WordsLink onOpen={() => openChatItem(home, number, activityBot ?? undefined)}>
        {children}
      </WordsLink>
    )
  }
  function ItemLinkSpan({
    node: _node,
    'data-orca-bot-item': item,
    'data-orca-bot-work-settings': settings,
    ...props
  }: SpanProps & {
    'data-orca-bot-item'?: string
    'data-orca-bot-work-settings'?: string
  }): React.JSX.Element {
    const topic = BOT_WORK_TOPICS.find((entry) => entry === settings)
    if (topic) {
      return <WorkSettingsLink topic={topic}>{props.children}</WorkSettingsLink>
    }
    if (item?.startsWith('orca:')) {
      return <BotItemLink url={item}>{props.children}</BotItemLink>
    }
    const number = item === undefined ? null : botItemReferenceNumber(`item:${item}`)
    return number === null ? (
      <Span {...props} />
    ) : (
      <ItemLink number={number}>{props.children}</ItemLink>
    )
  }
  return {
    remarkPlugins: [() => markItemLinks],
    sanitizeAttributes: { span: [ITEM_PROPERTY, WORK_SETTINGS_PROPERTY] },
    components: { span: ItemLinkSpan }
  }
}
