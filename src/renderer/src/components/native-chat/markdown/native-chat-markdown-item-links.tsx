// An agent's `[words](item:<n>)` in a chat whose home is a bot's or a group's: the words open that
// item (botItemPanel picks the panel). In any other chat they stay plain words: no item opens there.
// Likewise the exact links Orca gives a bot to its owner's settings (bot-work-intro.ts).
import {
  Children,
  createContext,
  isValidElement,
  useContext,
  type ComponentPropsWithoutRef,
  type ElementType,
  type KeyboardEvent,
  type ReactNode
} from 'react'
import { ListTodo } from 'lucide-react'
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
import { useTranslate } from '@/i18n/use-translate'
import { useBotsEnabled } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { sayBotItemNotOpened } from '@/lib/bot-link-open-feedback'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botOfHomeWorkspace } from '../../../../../shared/bots/workspaces/bot-homes'
import { botItemReferenceNumber } from '../../../../../shared/bots/items/bot-item-references'
import { formatBotItemNumber } from '#shared/bots/items/bot-items'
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

function plainText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return plainText(node.props.children)
  }
  return Children.toArray(node).map(plainText).join('')
}

function hasItemNumberToken(children: ReactNode, number: number): boolean {
  const token = formatBotItemNumber(number)
  const text = plainText(children).trim()
  return new RegExp(`(?:^|\\s)${token}(?:\\s|$)`).test(text)
}

type MarkdownNode = {
  type: string
  url?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

function markItemLinks(node: MarkdownNode): void {
  for (const child of node.children ?? []) {
    const number = child.type === 'link' ? botItemReferenceNumber(child.url) : null
    const topic = child.type === 'link' ? botWorkTopicOfLink(child.url) : null
    if (topic) {
      child.data = { hName: 'span', hProperties: { [WORK_SETTINGS_PROPERTY]: topic } }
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

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Item links; `span` draws every other span (mentions, visuals). */
export function createNativeChatItemLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'
  function ItemLink({ number, children }: { number: number; children: React.ReactNode }) {
    const t = useTranslate()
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
    const open = (): void => openChatItem(home, number, activityBot ?? undefined)
    const showSuffix = !hasItemNumberToken(children, number)
    const itemNumber = formatBotItemNumber(number)
    return (
      <a
        role="link"
        tabIndex={0}
        title={t('bots.items.link.openItem', 'Open item #{{number}}', { number })}
        data-orca-bot-item-link={String(number)}
        className="inline-flex max-w-full cursor-pointer items-baseline gap-1 rounded-md border border-border bg-accent/40 px-1.5 py-px align-baseline font-medium text-chat-foreground no-underline hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={open}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            open()
          }
        }}
      >
        <ListTodo
          aria-hidden="true"
          className="size-3 shrink-0 self-center text-chat-foreground-faint"
        />
        <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
        {showSuffix ? (
          <span
            aria-hidden="true"
            className="shrink-0 font-mono text-2xs tabular-nums text-chat-foreground-faint"
          >
            {itemNumber}
          </span>
        ) : null}
      </a>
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
