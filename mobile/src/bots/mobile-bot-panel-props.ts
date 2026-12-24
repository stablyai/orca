import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import type { BotItem } from '../../../src/shared/bots/bot-items'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileResolvedSessionHost } from '../session/native-chat/agent-session/mobile-paired-server-redirect'
import type { MobileGroupRoomTarget } from '../session/native-chat/agent-session/mobile-group-member-room'
import type { BotChatTreeActions } from './chat-tree/MobileBotChatTree'
import type { RouteBot } from './panel/use-route-bot'
import type { BotPanelOpen } from './items/use-bot-items-page-landing'
import type { MobileBotSettingsTab } from './settings/MobileBotSettingsTab'
import type { BotPanelOpenFile } from './items/bot-item-file-open'

export type MobileBotPanelProps = {
  /** What the page opens on. */
  open: BotPanelOpen
  /** Back, or closing the docked column. */
  onClose: () => void
  /** In the session's side column on a wide screen, under the session's own bar. */
  docked: boolean
  /** In front; covered by a page pushed over it, it reads nothing. */
  shown: boolean
  routeBot: RouteBot
  client: RpcClient | null
  /** The host answers: off, writes wait and say so. */
  online: boolean
  /** The computer the bot runs on, for "Studio Mac is offline." */
  hostName: string
  hostId: string
  executionHost?: ExecutionHostId
  worktreeId: string
  /** The phone's key for the bot's host (`hostBotsKey`). */
  hostKey: string
  /** The Needs you count the bot list carries, until the panel reads the items. */
  listNeedsYou: number
  onNewAutomation: (() => void) | null
  /** Drafts a message in the bot's chat (Edit in chat); the panel closes first. */
  onAskInChat: ((draft: string) => void) | null
  /** Opens an automation's runs on the Automations page. */
  onViewRuns: ((automationId: string) => void) | null
  onStartSuggestion: ((ask: string) => void) | null
  treeActions: BotChatTreeActions
  /** Opens the room a group member's chat is answered in, over the page. */
  onOpenRoom: (room: MobileGroupRoomTarget, resolvedHost?: MobileResolvedSessionHost) => void
  /** Opens an item's chat, or another chat of its agent by id; the panel closes first. */
  onOpenItemChat: (item: BotItem, chatId?: string) => void
  /** Opens a file an item links or comments on; Links chips and shared-bot teammates stay confined. */
  onOpenFile: BotPanelOpenFile
  home: Parameters<typeof MobileBotSettingsTab>[0]['home']
}
