import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { TabDragItemData } from '../../tab-group/drag/tab-drag-data'
import type { DropIndicator } from '../strip/drop-indicator'
import type { NativeChatTabSession } from '../session-actions/tab-session-history-switch'
import type { StructuredChatTabNamingFailure } from '@/runtime/native-chat/naming/structured-conversation-name'

/** What the strip draws for a terminal or native chat tab; never a source of agent identity. */
type SortableTabModel = Pick<
  TerminalTab,
  'id' | 'worktreeId' | 'title' | 'customTitle' | 'color' | 'shellOverride' | 'launchAgent'
>

export type SortableTabProps = {
  tab: SortableTabModel
  /** True when `tab.title` is a name the user typed, so its glyphs are text, not agent status. */
  titleIsUserNamed?: boolean
  /** Raw live title before folder-name fallback, so agent identity and activity read shell/default resets instead of a folder name. */
  signalTitle?: string
  /** The tab's agent, resolved by the caller from its own source of truth (pane signals or the chat's provider). */
  agent: string | null
  executionHostId?: string
  unifiedTabId: string
  groupId: string
  tabCount: number
  hasTabsToRight: boolean
  hasTabsToLeft: boolean
  isActive: boolean
  isPinned: boolean
  isExpanded: boolean
  onActivate: (tabId: string) => void
  onClose: (tabId: string) => void
  onCloseOthers: (tabId: string) => void
  onCloseToRight: (tabId: string) => void
  onCloseToLeft: (tabId: string) => void
  onCloseSplitPane?: () => void
  onSetCustomTitle: (tabId: string, title: string | null) => void
  onSetTabColor: (tabId: string, color: string | null) => void
  /** Owning bot for a bot chat tab; enables per-bot default tab color inheritance and menu actions. */
  botColorOwner?: { id: string; hostId: ExecutionHostId; name: string }
  botDefaultColor?: string | null
  onTogglePin: () => void
  onToggleExpand: (tabId: string) => void
  dragData: TabDragItemData
  dropIndicator?: DropIndicator
  /** True when this agent terminal can switch between the terminal and native chat views; surfaces the "Switch view" context-menu item. */
  canToggleViewMode?: boolean
  isChatView?: boolean
  onToggleViewMode?: () => void
  canSplitTerminal?: boolean
  nativeChat?: NativeChatTabSession
  /** A native chat whose generated name failed, unless the user named the tab. */
  namingFailure?: StructuredChatTabNamingFailure | null
  /** False for a tab that stays open, such as a bot's Home; it also cannot be pinned or renamed. */
  closable?: boolean
  /** False for a bot's side chats: only its Home holds the left. A pinned one can still be unpinned. */
  canPin?: boolean
  /** A bot's Home: marked so it reads as the one chat that stays first. */
  isBotHome?: boolean
  /** False for a bot's chats, which stay native chats. */
  canContinueInTerminal?: boolean
  /** Shown in place of the agent's icon, as a bot's picture on its chats. */
  identityIcon?: React.ReactNode
  /** Who the identity icon stands for when it cannot show all of them, as a group's members. */
  identityDetail?: string
  /** Unread raised outside the tab's own panes, as a group room's members' replies. */
  unread?: boolean
  /** A forked chat: the title carries the fork mark; the hover card names the source. */
  fork?: { describeSource: () => string }
}
