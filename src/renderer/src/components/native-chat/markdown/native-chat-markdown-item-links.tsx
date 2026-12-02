// An agent's `[words](item:<n>)` in a chat whose home is a bot's or a group's: the words open that
// item (botItemPanel picks the panel). In any other chat they stay plain words: no item opens there.
// `[words](orca://terminal/<handle>)` opens that terminal in any chat, as the OS link does.
import type { ComponentPropsWithoutRef, ElementType, KeyboardEvent } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { openBotItemNumber } from '@/components/bots/items/bot-item-open'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { openBotHome, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { sayBotItemNotOpened } from '@/lib/bot-link-open'
import { openTerminalLink } from '@/lib/terminal-link-open'
import { runBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import type { BotRef } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import { botItemReferenceNumber } from '../../../../../shared/bots/bot-item-references'
import { formatTerminalDeepLink, parseTerminalDeepLink } from '../../../../../shared/bot-deep-link'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

// Hast property sanitize must let through to the span renderer.
const ITEM_PROPERTY = 'dataOrcaBotItem'
// Sanitize and the URL transform drop `orca:` hrefs, so the handle rides a span instead.
const TERMINAL_PROPERTY = 'dataOrcaTerminal'

type MarkdownNode = {
  type: string
  url?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

function markItemLinks(node: MarkdownNode): void {
  for (const child of node.children ?? []) {
    const number = child.type === 'link' ? botItemReferenceNumber(child.url) : null
    const terminal = child.type === 'link' ? parseTerminalDeepLink(child.url ?? '') : null
    if (number !== null) {
      child.data = { hName: 'span', hProperties: { [ITEM_PROPERTY]: String(number) } }
    } else if (terminal) {
      child.data = { hName: 'span', hProperties: { [TERMINAL_PROPERTY]: terminal.handle } }
    } else {
      markItemLinks(child)
    }
  }
}

/** The bot or group whose home the chat is in, on the chat's own host; null for any other chat. */
function chatHome(
  bots: readonly Bot[],
  groups: readonly BotGroup[],
  workspaceId: string | null,
  hostId: ExecutionHostId | null
): { bot: BotRef; group: boolean } | null {
  const bot = findBotByWorkspace(bots, workspaceId, hostId ?? undefined)
  if (bot) {
    return { bot, group: false }
  }
  const onHost = hostId ? groups.filter((group) => group.hostId === hostId) : groups
  const group = botOfHomeWorkspace(onHost, workspaceId)
  return group ? { bot: group, group: true } : null
}

function openChatItem(home: { bot: BotRef; group: boolean }, number: number): void {
  // A newer click or navigation cancels it, so a slower read can't replace the item shown.
  void runBotThreadOpen(JSON.stringify([home.bot.hostId, home.bot.id, 'item', number]), (signal) =>
    openBotItemNumber(home, number, openBotHome, { signal }).then((outcome) =>
      sayBotItemNotOpened(outcome, home.bot.hostId)
    )
  )
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

function OrcaLink({ open, children }: { open: () => void; children: React.ReactNode }) {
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

/** Item links; `span` draws every other span (mentions, visuals). */
export function createNativeChatItemLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'
  function ItemLink({ number, children }: { number: number; children: React.ReactNode }) {
    const workspaceId = useAppStore((state) => state.activeWorktreeId)
    const hostId = useAppStore((state) => state.activeWorkspaceExecutionHostId ?? null)
    // Only a folder workspace can be an agent's home, so no other chat reads the lists; subscribed,
    // so a link drawn before they load becomes one when they do.
    const homes = useBotsEnabled() && parseWorkspaceKey(workspaceId ?? '')?.type === 'folder'
    const home = chatHome(useBots(homes), useBotGroups(homes), workspaceId, hostId)
    if (!home) {
      return <>{children}</>
    }
    return <OrcaLink open={() => openChatItem(home, number)}>{children}</OrcaLink>
  }
  function ItemLinkSpan({
    'data-orca-bot-item': item,
    'data-orca-terminal': terminalHandle,
    ...props
  }: SpanProps & {
    'data-orca-bot-item'?: string
    'data-orca-terminal'?: string
  }): React.JSX.Element {
    const number = item === undefined ? null : botItemReferenceNumber(`item:${item}`)
    // Raw HTML can carry the attribute too, so only a handle the link parser takes whole opens.
    const terminal =
      terminalHandle !== undefined &&
      parseTerminalDeepLink(formatTerminalDeepLink({ handle: terminalHandle }))?.handle ===
        terminalHandle
        ? terminalHandle
        : null
    if (number !== null) {
      return <ItemLink number={number}>{props.children}</ItemLink>
    }
    if (terminal) {
      return <OrcaLink open={() => void openTerminalLink(terminal)}>{props.children}</OrcaLink>
    }
    return <Span {...props} />
  }
  return {
    remarkPlugins: [() => markItemLinks],
    sanitizeAttributes: { span: [ITEM_PROPERTY, TERMINAL_PROPERTY] },
    components: { span: ItemLinkSpan }
  }
}
