import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from '../attachments/mobile-native-chat-file-attachment'
import { isRpcDeliveryUnknown } from '../../../../transport/rpc/rpc-delivery-ambiguity'
import { isLogicalClientCutoverError } from '../../../../transport/connection/logical-client-cutover-error'
import {
  nativeChatTerminalWrite,
  nativeChatTerminalDraftRead
} from '../../../../terminal/session/mobile-session-terminal-operations'
import {
  AGENT_TUI_COMMAND_KEY_INTERVAL_MS,
  agentTuiCommandKeys,
  typeAgentTuiCommand
} from '../../../../../../src/shared/agent-launch/startup/agent-tui-command-typing'
import { readTerminalSendAcknowledgment } from '../../../../../../src/shared/terminal/pty/lifecycle/terminal-send-acknowledgment'
import {
  AGENT_TUI_CLEAR_MAX_LINES,
  countAgentTuiInputLines,
  buildAgentTuiClearInputForText
} from '../../../../../../src/shared/agent-launch/startup/agent-tui-input-clear'

import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'

export type MobileNativeChatRpcSender = Parameters<typeof nativeChatTerminalWrite.request>[0]

type MobileTerminalClient = {
  id: string
  type: 'mobile'
}

/** What a card was showing as it was answered: the host drops the keys once its terminal asks something else. */
export type MobileNativeChatAnsweredPrompt =
  | { requireStartupDialog: string }
  | { requireInteractivePrompt: string }

type MobileNativeChatSendArgs = {
  client: RpcClient
  terminal: string
  expectedIncarnationId?: string
  requireAgentStatus?: 'sendable'
  requireEmptyDraft?: true
  text: string
  enter?: boolean
  agentPrompt?: true
  resolvedLaunchDraft?: { text: string; createdAt: number }
  mobileClient?: MobileTerminalClient
  inputClient?: { id: string; type: 'mobile' | 'desktop' }
  // Share this deadline across all heal/paste/text or selector writes in one user action.
  deadline?: number
  requireWriteSettlement?: true
  /** An empty text's Enter submits what earlier writes left in the prompt. */
  submitsPrompt?: true
  answers?: MobileNativeChatAnsweredPrompt
  /** Host-run, both: gated on TERMINAL_SEND_PRECEDING_WRITES_RUNTIME_CAPABILITY. */
  clearInput?: true
  precedingWrites?: MobileNativeChatPrecedingWrite[]
}

/** Typed ahead of the text by the host, so the page that asked may close. */
export type MobileNativeChatPrecedingWrite = { text: string; settleMs: number }

// Unknown delivery must not be called definite failure; structured queued drafts render as cards, not transcript echoes.
export type MobileNativeChatSendOutcome = 'accepted' | 'rejected' | 'unknown' | 'queued'

/** How one send goes: `alternate` does the other thing than the host's follow-up setting; `goal` sends the draft as the chat's goal objective. */
export type MobileNativeChatSendIntent = {
  alternate?: true
  goal?: true
  /** Words as typed, never read as a command (an approval's reply). */
  message?: true
  /** The skill picked to lead the text, which may share a mode command's name. */
  skillOrigin?: string | null
  /** Continues this usage-limit cut; the host refuses it once the chat has moved on. */
  usageLimitContinuationOfTurnItemId?: string
  /** A structured send's journal id, minted by the caller so it can be saved before the send leaves. */
  clientMessageId?: string
  onCreated?: (clientMessageId: string) => void
  /** Runs when an unconfirmed send's text goes back to the composer, so its attachments can follow. */
  onHandBack?: () => void
  /** Runs when the offline queue takes the message instead of sending it. */
  onQueued?: () => void
  /** A terminal chat's images, pasted into the agent's prompt ahead of the text; false when they didn't go in. */
  pasteImages?: () => Promise<boolean>
  /** The same paste, as writes the host makes itself. */
  imageWrites?: () => MobileNativeChatPrecedingWrite[]
  /** Runs when a goal is refused because the agent's own config turns goals off. */
  onGoalsDisabled?: () => void
  /** The chips this send carries, saved with it so a kill mid-send can return them. */
  carried?: {
    images: readonly PendingNativeChatImage[]
    files: readonly PendingNativeChatFile[]
  }
  /** A cross-agent target snapshotted for this send (e.g. from the offline queue). */
  targetSelection?: StructuredAgentSessionTargetSelection
  /** Sent by the offline queue's drain, so a send cut off by a restart goes back to that queue. */
  fromOfflineQueue?: true
  /** A message the phone queued offline, or one sent again: it carries its own inputs and the send never touches the composer. */
  queued?: MobileNativeChatOwnInputs
}

// Spelled out, not taken from the queue module: this type is read by programs that must not load the page's storage.
export type MobileNativeChatOwnInputs = {
  id: string
  images: readonly PendingNativeChatImage[]
  files: readonly PendingNativeChatFile[]
  skills: readonly AgentJournalSkillRef[]
  skillOrigin: string | null
  targetSelection?: StructuredAgentSessionTargetSelection
  clientMessageId?: string
}

export type MobileNativeChatWriteOutcome = Exclude<MobileNativeChatSendOutcome, 'queued'>

// Bound reconnect wait so an interactive send cannot keep the composer locked indefinitely.
export const MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS = 15_000
export const MOBILE_NATIVE_CHAT_MIN_WRITE_TIMEOUT_MS = 2_000

// One action gets one budget; multi-write sequences must not multiply the send timeout.
export function openMobileNativeChatSendBudget(): number {
  return Date.now() + MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS
}

export async function readMobileNativeChatInputClear(args: {
  client: MobileNativeChatRpcSender
  terminal: string
  deadline: number
  seededText?: string
}): Promise<string | null> {
  let draft: string | undefined
  const timeoutMs = Math.min(MOBILE_NATIVE_CHAT_MIN_WRITE_TIMEOUT_MS, args.deadline - Date.now())
  if (timeoutMs > 0) {
    try {
      const response = await nativeChatTerminalDraftRead.request(
        args.client,
        { terminal: args.terminal, screen: true, limit: 1 },
        { timeoutMs, budgetSpansConnect: true }
      )
      const result = nativeChatTerminalDraftRead.interpret(response)
      if (result.accepted) {
        draft = result.value.terminal?.draft
      }
    } catch {
      // Older or unreadable hosts still send using the bounded maximum clear.
    }
  }
  if (
    [draft, args.seededText].some(
      (text) => text !== undefined && countAgentTuiInputLines(text) > AGENT_TUI_CLEAR_MAX_LINES
    )
  ) {
    return null
  }
  const clearInput = buildAgentTuiClearInputForText(draft)
  const seededClear =
    args.seededText === undefined ? undefined : buildAgentTuiClearInputForText(args.seededText)
  return seededClear && seededClear.length > clearInput.length ? seededClear : clearInput
}

export async function sendMobileNativeChatMessageWithOutcome(
  args: MobileNativeChatSendArgs
): Promise<MobileNativeChatWriteOutcome> {
  const inputClient = args.inputClient ?? args.mobileClient
  const { clearInput, precedingWrites = [] } = args
  const budgetMs =
    args.deadline === undefined ? MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS : args.deadline - Date.now()
  // Starting an underfunded final write risks delivery followed by a false timeout.
  if (budgetMs < MOBILE_NATIVE_CHAT_MIN_WRITE_TIMEOUT_MS) {
    return 'rejected'
  }
  // The host's own pauses are not transport time.
  const timeoutMs = precedingWrites.reduce((total, { settleMs }) => total + settleMs, budgetMs)
  try {
    const response = await nativeChatTerminalWrite.request(
      args.client,
      {
        terminal: args.terminal,
        ...(args.requireEmptyDraft ? { requireEmptyDraft: true as const } : {}),
        ...(args.expectedIncarnationId
          ? { expectedIncarnationId: args.expectedIncarnationId }
          : {}),
        ...(args.requireAgentStatus ? { requireAgentStatus: args.requireAgentStatus } : {}),
        text: args.text,
        enter: args.enter ?? true,
        ...(args.agentPrompt ? { agentPrompt: true as const } : {}),
        ...(clearInput ? { clearInput } : {}),
        ...(precedingWrites.length > 0 ? { precedingWrites } : {}),
        ...(args.requireWriteSettlement ? { requireWriteSettlement: true as const } : {}),
        ...(args.submitsPrompt ? { submitsPrompt: true as const } : {}),
        ...args.answers,
        ...(args.resolvedLaunchDraft ? { resolvedLaunchDraft: args.resolvedLaunchDraft } : {}),
        ...(inputClient ? { client: inputClient } : {})
      },
      // Spend reconnect and write time from one deadline so the composer cannot remain locked for twice its budget.
      { timeoutMs, budgetSpansConnect: true }
    )
    if (args.requireWriteSettlement && response.ok) {
      const acknowledgment = readTerminalSendAcknowledgment(response.result)
      if (acknowledgment === 'unverifiable') {
        return 'unknown'
      }
      if (acknowledgment === 'refused') {
        return 'rejected'
      }
    }
    if (nativeChatTerminalWrite.interpret(response) !== true) {
      return 'rejected'
    }
    return 'accepted'
  } catch (error) {
    // Cutover cannot prove whether the desktop received the frame; report unknown and never retry automatically.
    return isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error)
      ? 'unknown'
      : 'rejected'
  }
}

export async function typeMobileNativeChatCommandWithOutcome(args: {
  client: RpcClient
  terminal: string
  command: string
  resolvedLaunchDraft?: { text: string; createdAt: number }
  mobileClient?: MobileTerminalClient
  deadline?: number
  /** The host clears the input and types the keys itself. */
  whole?: boolean
}): Promise<MobileNativeChatWriteOutcome> {
  if (args.whole) {
    const keys = agentTuiCommandKeys(args.command)
    return sendMobileNativeChatMessageWithOutcome({
      ...args,
      text: keys.pop()!,
      enter: false,
      clearInput: true,
      precedingWrites: keys.map((text) => ({ text, settleMs: AGENT_TUI_COMMAND_KEY_INTERVAL_MS }))
    })
  }
  let writeIndex = 0
  return typeAgentTuiCommand({
    command: args.command,
    write: (key) => {
      const isSubmit = writeIndex === args.command.length + 1
      writeIndex += 1
      return sendMobileNativeChatMessageWithOutcome({
        client: args.client,
        terminal: args.terminal,
        text: key,
        enter: false,
        ...(isSubmit && args.resolvedLaunchDraft
          ? { resolvedLaunchDraft: args.resolvedLaunchDraft }
          : {}),
        ...(args.mobileClient ? { mobileClient: args.mobileClient } : {}),
        ...(args.deadline === undefined ? {} : { deadline: args.deadline })
      })
    }
  })
}

// Clear in a separate write: prefixing multiline Ctrl+U bursts onto body text was observed to submit literal control bytes and retain the draft.
export async function clearMobileNativeChatInput(args: {
  client: RpcClient
  terminal: string
  clearInput: string | null
  mobileClient?: MobileTerminalClient
  deadline?: number
}): Promise<boolean> {
  const timeoutMs =
    args.deadline === undefined ? MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS : args.deadline - Date.now()
  if (args.clearInput === null || timeoutMs < MOBILE_NATIVE_CHAT_MIN_WRITE_TIMEOUT_MS) {
    return false
  }
  try {
    const response = await nativeChatTerminalWrite.request(
      args.client,
      {
        terminal: args.terminal,
        text: args.clearInput,
        enter: false,
        ...(args.mobileClient ? { client: args.mobileClient } : {})
      },
      { timeoutMs, budgetSpansConnect: true }
    )
    return nativeChatTerminalWrite.interpret(response) === true
  } catch {
    // A failed clear must not send the body on top of an uncleared line.
    return false
  }
}
