import type { ReadTerminalDraft } from '@/components/terminal-pane/chat/terminal-composer-draft-read'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatSession } from '../../../../shared/native-chat/native-chat-types'
import type { NativeChatContextMenuActions } from './pane/actions/use-native-chat-context-menu'

/** The live screen of the terminal under a chat; `subscribe` fires after parsed output and resizes. */
export type NativeChatTerminalScreen = {
  read: () => string
  subscribe: (onChange: () => void) => () => void
}

export type NativeChatBridgeViewProps = {
  mode?: 'bridge'
  /** The terminal tab hosting the agent. paneKey is `${tabId}:${leafId}`. */
  terminalTabId: string
  isVisible: boolean
  /** This pane's split group holds focus; a revealed sibling column must not take the caret. */
  isFocusedGroup: boolean
  paneKey?: string
  targetPtyId?: string | null
  launchAgent?: TuiAgent | null
  /** Trusted title/foreground fallback for manually-started agents. */
  resolvedAgent?: TuiAgent | null
  /** Whether this pane owns the tab's launch draft; false for split siblings. */
  ownsTabWideLaunchDraft: boolean
  onSwitchToTerminal?: () => void
  terminalScreen?: NativeChatTerminalScreen
  /** The user's text on the agent's input line: '' when it is empty, null when unreadable. */
  readTerminalDraft?: ReadTerminalDraft
  contextMenuActions?: Omit<NativeChatContextMenuActions, 'onPaste'>
}

export type NativeChatStructuredViewProps = {
  mode: 'structured'
  tabId: string
  groupId?: string
  sessionId: string
  target: RuntimeClientTarget
  agent: AgentType
  isVisible: boolean
  /** This pane's split group holds focus; a revealed sibling column must not take the caret. */
  isFocusedGroup: boolean
  contextMenuActions?: Omit<NativeChatContextMenuActions, 'onPaste'>
}

export type NativeChatResolvedViewProps = {
  paneKey: string
  agent: NativeChatSession['agent']
  sessionId: string | null
  transcriptPath: string | null
  isVisible: boolean
  /** This pane's split group holds focus; a revealed sibling column must not take the caret. */
  isFocusedGroup: boolean
  targetPtyId: string | null
  terminalTabId: string
  ownsTabWideLaunchDraft: boolean
  onSwitchToTerminal?: () => void
  terminalScreen?: NativeChatTerminalScreen
  /** The user's text on the agent's input line: '' when it is empty, null when unreadable. */
  readTerminalDraft?: ReadTerminalDraft
  contextMenuActions?: Omit<NativeChatContextMenuActions, 'onPaste'>
}

export type NativeChatViewProps = NativeChatBridgeViewProps | NativeChatStructuredViewProps
