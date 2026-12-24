import { useMemo } from 'react'
import { structuredAgentSessionComposerSnapshot } from '../../../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import type {
  NativeChatClaudeAccountChipProps
} from '../../claude-account/NativeChatClaudeAccountChip'
import type {
  NativeChatClaudePin
} from '@/components/native-chat/claude-account/use-native-chat-claude-account'
import type { NativeChatMcpTrayState } from '@/components/native-chat/mcp/use-native-chat-mcp-tray'
import type { CaptureStructuredAgentSessionPresentation } from '../../session/structured/writes/use-structured-agent-session-mutate'
import type { AgentSessionThreadGoalOutcome } from '../../../../../../shared/agent-session/failures/agent-session-write-failure'
import type { AgentSessionConversationCommand } from '../../../../../../shared/agent-session/conversation-context/agent-session-conversation-command'
import type { NativeChatComposerImageAttachment } from '@/store/native-chat/attachments/native-chat-image-attachment'
import type { StructuredAgentSessionSendRequest } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-slot'
import type { NativeChatSendFollowUp } from '../../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { StructuredAgentSessionCommandOutcome } from '../../../../../../shared/agent-session/view/structured-agent-session-composer'
import type {
  SessionOptionsSurface,
  SessionOptionDescriptor
} from '../../../../../../shared/native-chat/input/native-chat-session-options'
import type { NativeChatOptionPickerRequest } from '../../session/options/controls/native-chat-option-picker-request'
import type { NativeChatHarnessSwitchControl } from '../../session/options/structured/use-native-chat-harness-switch'
import type {
  AgentSessionPromptSuggestion,
  AgentSessionSlashCommand
} from '../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentContextUsage } from '../../../../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import type { NativeChatComposerErrorDetail } from '../controls/native-chat-composer-error-detail'
import type { NativeChatSideChat } from '../../messages/actions/use-native-chat-side-chat'

export type NativeChatStructuredComposerTransport = {
  capturePresentation: CaptureStructuredAgentSessionPresentation
  /** A group addresses a quoted reply before the composer adds its quote; a command goes without one. */
  addressReply?: (
    text: string,
    botId?: string
  ) => { text: string; command?: true } | { error: string }
  conversationCommands?: readonly AgentSessionConversationCommand[]
  compactInstructions?: boolean
  send: (
    text: string,
    attachments: readonly NativeChatComposerImageAttachment[],
    request?: StructuredAgentSessionSendRequest & { onLaunchAbandoned?: () => void }
  ) => boolean | 'queued' | Promise<boolean>
  /** A send is out: Send stays disabled, and a send returns false, until it settles. */
  sendOut?: boolean
  /** Send is held for this reason, which the disabled button says. */
  sendBlockedReason?: string
  /** What a plain send does now, and whether Cmd/Ctrl+Enter would send it the other way. */
  sendFollowUp?: NativeChatSendFollowUp
  /** Sending into the running turn cancels it first: mid-turn steer controls read Interrupt & send. */
  steerInterrupts?: boolean
  /** `onSent` fires once a conversation command leaves for the host, before its reply. */
  dispatchCommand: (
    text: string,
    onSent?: () => void,
    options?: { requireConfirmed?: boolean }
  ) => Promise<StructuredAgentSessionCommandOutcome>
  optionsSurface: SessionOptionsSurface
  optionSnapshot: SessionOptionDescriptor[]
  optionPickerRequest?: NativeChatOptionPickerRequest | null
  harnessSwitch?: NativeChatHarnessSwitchControl | null
  /** Use host-reported slash commands, falling back to curated catalogs for older hosts. */
  sessionCommands?: readonly AgentSessionSlashCommand[]
  /** Request command refresh; updated choices arrive through sessionCommands. */
  refreshCommands?: () => void
  setCommandsMenuOpen?: (open: boolean) => void
  /** The open menu's host read is in flight; an empty filter may still fill in. */
  commandsChecking?: boolean
  /** False when the agent takes no image input, as its host registered it. */
  acceptsImages?: boolean
  /** Text-only launches resolve chip IDs to host paths after upload. */
  preserveImageReferences?: boolean
  /** The session's context usage; null until the journal can state it. */
  contextUsage?: StructuredAgentContextUsage | null
  /** The agent's guess at the next prompt, absent while a queued message will be sent next. */
  promptSuggestion?: AgentSessionPromptSuggestion | null
  /** Presentation owner of a staged composer; its transport and attachments remain local. */
  pendingCreationId?: string
  worktreeId?: string
  /** Present only where the host can set this session's goal. */
  threadGoal?: {
    setObjective: (objective: string) => Promise<AgentSessionThreadGoalOutcome>
  }
  /** `/btw`; absent where Orca can't fork this chat, so the command stays the agent's. */
  sideChat?: NativeChatSideChat
  /** A Claude chat's account, once its host has said which one it runs on. */
  claudeAccount?: NativeChatClaudeAccountChipProps
  /** The Claude account this chat is pinned to, which its sign-in uses instead of the selected one. */
  claudePin?: NativeChatClaudePin
  /** Present only where the host can read this chat's Codex account usage. */
  accountUsage?: { open: () => void }
  /** Present only where the host manages this agent's MCP servers; `/mcp` opens Orca's MCP tray. */
  mcpPanel?: NativeChatMcpTrayState & { agent: string; agentLabel: string }
  /** Present only where this chat can fork; `run` answers with a notice when it didn't fork. */
  fork?: { run: () => string | null }
  onError: (message: string | null, detail?: NativeChatComposerErrorDetail) => void
  /** A local send: brings the latest into view at the press, not when the host answers. */
  onSubmitted?: () => void
  /** At the press, the reveal to run once the host admits the message. */
  captureAdmittedReveal?: () => () => void
  runtime: 'local' | 'remote'
  /** The session behind this composer; a real user send relinquishes orchestration ownership. */
  sessionId: string
  attachmentStagingScope?: string
  keepDraftUntilAccepted?: boolean
  /** Owning runtime for that report; null is the local runtime. */
  runtimeEnvironmentId: string | null
  /** The host has not confirmed this chat: session uploads wait for publication. */
  sessionPending?: boolean
  sessionPendingNotice?: string
}

/** A live composer's transport, without the running session's interaction mode while a switch to another agent is staged. */
export function useNativeChatComposerStructuredTransport(
  transport: NativeChatStructuredComposerTransport | undefined,
  live: boolean
): NativeChatStructuredComposerTransport | undefined {
  return useMemo(() => {
    if (!transport) {
      return undefined
    }
    const optionSnapshot = structuredAgentSessionComposerSnapshot(
      transport.optionSnapshot,
      live && transport.harnessSwitch?.pickedTargetSelection !== undefined
    )
    return optionSnapshot === transport.optionSnapshot
      ? transport
      : { ...transport, optionSnapshot }
  }, [live, transport])
}
