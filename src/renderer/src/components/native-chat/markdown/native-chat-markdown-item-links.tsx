// An agent's `[words](item:<n>)` in a chat whose home is a bot's or a group's: the words open that
// item (botItemPanel picks the panel). In any other chat they stay plain words: no item opens there.
import type { ComponentPropsWithoutRef, ElementType, KeyboardEvent } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { openBotItemNumber } from '@/components/bots/items/bot-item-open'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { openBotHome, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { sayBotItemNotOpened } from '@/lib/bot-link-open'
import { runBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import { botItemReferenceNumber } from '../../../../../shared/bots/bot-item-references'
import { workspaceMayHaveAgent } from '../../../../../shared/bots/workspace-agent-resolution'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  useNativeChatVisualOwner,
  type NativeChatVisualOwner
} from '../media/visuals/native-chat-visual-owner'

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

type ChatHome = { bot: Bot; group: false } | { bot: BotGroup; group: true }

/** The bot or group whose home the chat is in, on the chat's own host; null for any other chat. */
function chatHome(
  bots: readonly Bot[],
  groups: readonly BotGroup[],
  workspaceId: string | null,
  hostId: ExecutionHostId | null
): ChatHome | null {
  const bot = findBotByWorkspace(bots, workspaceId, hostId ?? undefined)
  if (bot) {
    return { bot, group: false }
  }
  const onHost = hostId ? groups.filter((group) => group.hostId === hostId) : groups
  const group = botOfHomeWorkspace(onHost, workspaceId)
  return group ? { bot: group, group: true } : null
}

function openChatItem(home: ChatHome, number: number, owner: NativeChatVisualOwner | null): void {
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  // The Items sidebar follows the active workspace, which can still point to another host.
  const showHomeFirst =
    !home.group &&
    owner?.target.kind === 'environment' &&
    owner.worktreeId === folderWorkspaceKey(home.bot.folderWorkspaceId) &&
    (activeWorktreeId !== owner.worktreeId || activeWorkspaceExecutionHostId !== home.bot.hostId)
  // A newer click or navigation cancels it, so a slower read can't replace the item shown.
  void runBotThreadOpen(JSON.stringify([home.bot.hostId, home.bot.id, 'item', number]), (signal) =>
    openBotItemNumber(home, number, openBotHome, {
      signal,
      always: showHomeFirst ? home.bot : undefined
    }).then((outcome) => sayBotItemNotOpened(outcome, home.bot.hostId))
  )
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Item links; `span` draws every other span (mentions, visuals). */
export function createNativeChatItemLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'
  function ItemLink({ number, children }: { number: number; children: React.ReactNode }) {
    const owner = useNativeChatVisualOwner()
    // A paired chat's tab can belong to a different workspace or host than the window's selection.
    const workspaceId = useAppStore((state) => owner?.worktreeId ?? state.activeWorktreeId)
    const hostId = useAppStore((state) =>
      owner ? getRuntimeTargetHostId(owner.target) : state.activeWorkspaceExecutionHostId
    )
    const homes = useBotsEnabled() && workspaceMayHaveAgent(workspaceId)
    const home = chatHome(useBots(homes), useBotGroups(homes), workspaceId, hostId)
    if (!home) {
      return <>{children}</>
    }
    const open = (): void => openChatItem(home, number, owner)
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
    node: _node,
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
