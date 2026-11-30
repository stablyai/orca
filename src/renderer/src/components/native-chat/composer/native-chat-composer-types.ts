import type { StepEffort } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatAfterStopSend } from './submit/native-chat-composer-target'
import type { NativeChatOptimisticSendOutcome } from '../session/terminal/delivery/native-chat-optimistic-send-outcome'
import type { NativeChatLocalCommandAnswer } from '../session/options/terminal/use-native-chat-local-command-answer'
import type { NativeChatLaunchSeed } from '../drafts/native-chat-launch-seed'
import type { NativeChatStructuredComposerTransport } from './submit/native-chat-structured-composer-transport'
import type { NativeChatComposerNotice } from './controls/native-chat-composer-notice'
import type { LinkedPromptSource } from '@/lib/workspace/creation/linked-prompt-source'
import type { NativeChatRecallSource } from '../drafts/native-chat-sent-prompt-history'

/** A room target `@` lists, e.g. a bot group's member or another bot from a bot's chat. */
export type NativeChatRoomMention = {
  name: string
  /** Its value in the `@` menu where names can repeat (bots on two computers); its name when absent. */
  key?: string
  /** The bot it is, where its chats can be opened from its row. */
  id?: string
  /** Stable identity for "recently mentioned", so a rename keeps its place. */
  recentKey?: string
  icon: React.ReactNode
  /** What a bot is for: `@` matches it and the hover title shows it, but the row does not. */
  detail?: string
  /** A line shown after the name, as written (the chat's own bot: "Your other chats"). */
  note?: string
  /** Shown before the note, such as an agent's status. */
  noteIcon?: React.ReactNode
  /** Shown but not pickable, with this tag (a paused bot). */
  unavailable?: string
  /** The computer it runs on, as a pill on its second line, for a bot on another computer. */
  host?: React.ReactNode
  /** Shown dimmed in its place, still pickable: its computer isn't connected now. */
  dimmed?: true
}

/** A multi-agent room: `@` names members, and the reply control reads the draft. A bot's own chat
 *  lists the other bots above files instead. */
/** A member's value in the `@` menu. */
export function nativeChatMentionValue(mention: NativeChatRoomMention): string {
  return mention.key ?? mention.name
}

export type NativeChatComposerRoom = {
  replies?: {
    label: (draft: string) => string
    /** `focusComposer` is where focus lands after a pick. */
    render: (label: string, focusComposer?: () => void) => React.ReactNode
  }
  mentions: readonly NativeChatRoomMention[]
  placeholder: string
  /** Keeps the context ring's place while its session has nothing to report. */
  holdsContextUsage?: true
  withFiles?: true
}

/** A launch prompt that is the page's whole box: the chat's own control row, with the page's agent and button. */
export type NativeChatLaunchToolbar = {
  /** Draws the + button, in place of the chat's own. */
  attach?: (attach: { disabled: boolean; onAttach: () => void }) => React.ReactNode
  /** The issue or PR the task is linked to, shown as a pill where the task names it. */
  linkedSource?: LinkedPromptSource | null
  /** The user deleted that pill. */
  onUnlinkSource?: () => void
  /** The text and caret after each edit or move. */
  onCaret?: (text: string, caret: number) => void
  agent: React.ReactNode
  /** Set by the agent picker, which holds the effort here. */
  stepEffortRef?: React.RefObject<StepEffort | null>
  primary: React.ReactNode
  onEscape: () => void
}

export type NativeChatComposerProps = {
  room?: NativeChatComposerRoom
  /** Tab hosting the agent; used to resolve the live ptyId + runtime settings. */
  terminalTabId: string
  /** Input-only edit session: every submit saves, Escape cancels, and send-only actions are absent. */
  editSession?: {
    save: () => void
    cancel: () => void
    canSave: boolean
    saveBlockedReason?: string
  }
  /** Stable split-leaf identity; unlike a PTY id, this survives reconnects. */
  paneKey: string
  /** Unsent-draft owner; defaults to paneKey, while structured chats share conversation scope. */
  draftScopeKey?: string
  /** Specific split-pane PTY this chat view owns. */
  targetPtyId: string | null
  agent: AgentType
  /** Guard desktop sends while a mobile client owns the terminal input lease. */
  canSend?: boolean
  /** Disable unavailable input and show this reason as its placeholder. */
  unavailableHint?: string | undefined
  /** True while the hosted TUI reports an in-flight turn; swaps Send to Stop. */
  isWorking?: boolean
  /** This client's Stop request is in flight: the Stop control is disabled and says so. */
  isStopping?: boolean
  /** While Stopping, queue a card or send for the host to hold until settlement. */
  afterStop?: NativeChatAfterStopSend
  /** Interrupt the hosted agent, usually by sending ESC into the PTY. */
  onStop?: () => void
  /** False while Escape must not stop the turn, e.g. a new bot's first turn: only the Stop button does. */
  escapeStops?: boolean
  /** Render an optimistic echo until the real transcript turn lands. */
  onOptimisticSend?: (text: string, imagePaths?: string[]) => string | undefined
  /** Settle an optimistic echo whose write was refused or never acknowledged. */
  optimisticSendOutcome?: NativeChatOptimisticSendOutcome
  /** Remove an optimistic echo when its delayed submit is canceled. */
  onOptimisticSendCanceled?: (pendingId: string) => void
  /** A prompt card owns the input region; the composer stays mounted but hidden. */
  inputOwnedByCard?: boolean
  /** Record non-turn commands; output holds the host’s response when the agent never saw it. */
  onSlashCommand?: (command: string, output?: string) => void
  /** The host's own answer to a command the agent must not see, or null to send it. */
  answerCommandLocally?: NativeChatLocalCommandAnswer
  /** Anything sent to the terminal: a message, a command or a session option. */
  onSubmitted?: () => void
  /** Picker-only agent commands continue in the hosted TUI after dispatch. */
  onSwitchToTerminal?: () => void
  /** The tab's launch seed as this pane sees it. */
  launchSeed?: NativeChatLaunchSeed
  /** Structured journal transport; absent keeps the existing PTY path unchanged. */
  structuredTransport?: NativeChatStructuredComposerTransport
  /** Compose against the source checkout until the new workspace and session exist. */
  workspacePending?: true
  /** The first prompt in an agent's launch panel: two lines that grow, Attach and dictation as its only controls,
   *  no /resume, the launch workspace's skills, and a draft kept in memory until the launch. */
  launchPrompt?: {
    placeholder: string
    onEmptySubmit: () => void
    toolbar?: NativeChatLaunchToolbar
  }
  /** Cmd/Ctrl+Shift+Enter steers the head queued card; false when it can't. */
  steerHead?: () => boolean
  /** Up in an empty composer edits the newest queued message; false when there is none to edit. */
  editNewestQueued?: () => boolean
  /** The chat's own notices, shown in the composer's notice card above its input. */
  notices?: readonly NativeChatComposerNotice[]
  /** The conversation Up/Down recalls prompts from. */
  recallSource?: NativeChatRecallSource
  /** The terminal agent's session; a new one in the same pane is a different conversation. */
  conversationId?: string | null
  /** Dictation never sends on its own here. A group room's host resolves who a post reaches when it
   *  sends, so a rename this window hasn't seen yet could widen the audience of an automatic send. */
  keepsDictationAsDraft?: true
}
