import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from '../attachments/mobile-native-chat-file-attachment'
import { isRpcDeliveryUnknown } from '../../../../transport/rpc/rpc-delivery-ambiguity'
import { isLogicalClientCutoverError } from '../../../../transport/connection/logical-client-cutover-error'
import {
  nativeChatTerminalWrite,
  nativeChatTerminalDraftRead
} from '../../../../terminal/session/mobile-session-terminal-operations'
import { typeAgentTuiCommand } from '../../../../../../src/shared/agent-launch/startup/agent-tui-command-typing'
import { readTerminalSendAcknowledgment } from '../../../../../../src/shared/terminal/pty/lifecycle/terminal-send-acknowledgment'
import {
  AGENT_TUI_CLEAR_MAX_LINES,
  countAgentTuiInputLines,
  buildAgentTuiClearInputForText
} from '../../../../../../src/shared/agent-launch/startup/agent-tui-input-clear'

import {
  isSameTerminalText,
  parseUnsentTerminalInput,
  readUnsentTerminalInput,
  type TerminalInputRead,
  type UnsentTerminalInput
} from '../../../../../../src/shared/agent-session/view/unsent-terminal-input'
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'

export type MobileNativeChatRpcSender = Parameters<typeof nativeChatTerminalWrite.request>[0]

type MobileTerminalClient = {
  id: string
  type: 'mobile'
}

type MobileNativeChatSendArgs = {
  client: RpcClient
  terminal: string
  text: string
  enter?: boolean
  resolvedLaunchDraft?: { text: string; createdAt: number }
  mobileClient?: MobileTerminalClient
  // Share this deadline across all heal/paste/text or selector writes in one user action.
  deadline?: number
  requireWriteSettlement?: true
  /** An empty text's Enter submits what earlier writes left in the prompt. */
  submitsPrompt?: true
  /** A startup-dialog card's choice: the host refuses it unless its screen still reads as this card. */
  requireStartupDialog?: string
}

// Unknown delivery must not be called definite failure; structured queued drafts render as cards, not transcript echoes.
export type MobileNativeChatSendOutcome = 'accepted' | 'rejected' | 'unknown' | 'queued'

/** How one send goes: `alternate` does the other thing than the host's follow-up setting; `goal` sends the draft as the chat's goal objective. */
export type MobileNativeChatSendIntent = {
  alternate?: true
  goal?: true
  /** Words as typed, never read as a command (an approval's reply). */
  message?: true
  /** Continues this usage-limit cut; the host refuses it once the chat has moved on. */
  usageLimitContinuationOfTurnItemId?: string
  /** A structured send's journal id, minted by the caller so it can be saved before the send leaves. */
  clientMessageId?: string
  onCreated?: (clientMessageId: string) => void
  /** Runs when an unconfirmed send's text goes back to the composer, so its attachments can follow. */
  onHandBack?: () => void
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
  /** A message the phone queued offline: it carries its own inputs and the send never touches the composer. */
  // Spelled out, not taken from the queue module: this type is read by programs that must not load the page's storage.
  queued?: {
    id: string
    images: readonly PendingNativeChatImage[]
    files: readonly PendingNativeChatFile[]
    skills: readonly AgentJournalSkillRef[]
    skillOrigin: string | null
    targetSelection?: StructuredAgentSessionTargetSelection
  }
}

export type MobileNativeChatWriteOutcome = Exclude<MobileNativeChatSendOutcome, 'queued'>

// Bound reconnect wait so an interactive send cannot keep the composer locked indefinitely.
export const MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS = 15_000
export const MOBILE_NATIVE_CHAT_MIN_WRITE_TIMEOUT_MS = 2_000

// One action gets one budget; multi-write sequences must not multiply the send timeout.
export function openMobileNativeChatSendBudget(): number {
  return Date.now() + MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS
}

/** What the read proves is on the line; null when the host couldn't look. A host that predates
 *  `composer` names only a line it could read. */
export const unsentMobileTerminalInput = (
  read: TerminalInputRead | null | undefined
): UnsentTerminalInput | null =>
  read && !read.composer && read.source !== 'screen-unavailable'
    ? parseUnsentTerminalInput(read.draft ?? '')
    : readUnsentTerminalInput(read)

export const shownTerminalLine = (read: TerminalInputRead | undefined): string | null =>
  read?.composer?.line ?? read?.draft ?? null

/** The agent's input line as its host reads it; undefined when the host can't say. */
export async function readMobileTerminalDraft(
  client: MobileNativeChatRpcSender,
  terminal: string,
  timeoutMs = MOBILE_NATIVE_CHAT_MIN_WRITE_TIMEOUT_MS,
  rows = 1
): Promise<TerminalInputRead | undefined> {
  try {
    const response = await nativeChatTerminalDraftRead.request(
      client,
      { terminal, screen: true, limit: rows, composer: true },
      { timeoutMs, budgetSpansConnect: true }
    )
    const result = nativeChatTerminalDraftRead.interpret(response)
    return result.accepted ? result.value.terminal : undefined
  } catch {
    return undefined
  }
}

/** The keys that empty a line, for the host's count of typing there; more typing refuses them. */
type MobileInputClear = { text: string; typed: number | undefined }

// What a send's person agreed to clear, by terminal, until its first clear takes it.
const agreedTyped = new Map<string, number>()

export function agreeMobileInputClear(terminal: string, typed: number | undefined): void {
  if (typed === undefined) {
    agreedTyped.delete(terminal)
  } else {
    agreedTyped.set(terminal, typed)
  }
}

export async function readMobileNativeChatInputClear(args: {
  client: MobileNativeChatRpcSender
  terminal: string
  deadline: number
  seededText?: string
  /** For a write that asks nothing: null rather than a clear that deletes what a person left. */
  keepsLine?: boolean
}): Promise<MobileInputClear | null> {
  const timeoutMs = Math.min(MOBILE_NATIVE_CHAT_MIN_WRITE_TIMEOUT_MS, args.deadline - Date.now())
  const read =
    timeoutMs > 0 ? await readMobileTerminalDraft(args.client, args.terminal, timeoutMs) : undefined
  const unsent = unsentMobileTerminalInput(read)
  const typed = read?.composer?.typed
  const agreed = agreedTyped.get(args.terminal) ?? typed
  agreedTyped.delete(args.terminal)
  // A line the host can't read whole takes the bounded maximum clear, once someone agreed to it.
  const draft = read?.composer?.line === null ? undefined : read?.draft
  if (
    !unsent ||
    typed !== agreed ||
    (args.keepsLine && (unsent.loss || !isSameTerminalText(unsent.words, args.seededText ?? ''))) ||
    [draft, args.seededText].some(
      (text) => text !== undefined && countAgentTuiInputLines(text) > AGENT_TUI_CLEAR_MAX_LINES
    )
  ) {
    return null
  }
  const clearInput = buildAgentTuiClearInputForText(draft)
  const seededClear =
    args.seededText === undefined ? undefined : buildAgentTuiClearInputForText(args.seededText)
  const isSeedLonger = seededClear && seededClear.length > clearInput.length
  return { text: isSeedLonger ? seededClear : clearInput, typed }
}

export async function sendMobileNativeChatMessageWithOutcome(
  args: MobileNativeChatSendArgs
): Promise<MobileNativeChatWriteOutcome> {
  const timeoutMs =
    args.deadline === undefined ? MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS : args.deadline - Date.now()
  // Starting an underfunded final write risks delivery followed by a false timeout.
  if (timeoutMs < MOBILE_NATIVE_CHAT_MIN_WRITE_TIMEOUT_MS) {
    return 'rejected'
  }
  try {
    const response = await nativeChatTerminalWrite.request(
      args.client,
      {
        terminal: args.terminal,
        text: args.text,
        enter: args.enter ?? true,
        ...(args.requireWriteSettlement ? { requireWriteSettlement: true as const } : {}),
        ...(args.submitsPrompt ? { submitsPrompt: true as const } : {}),
        ...(args.requireStartupDialog !== undefined
          ? { requireStartupDialog: args.requireStartupDialog }
          : {}),
        ...(args.resolvedLaunchDraft ? { resolvedLaunchDraft: args.resolvedLaunchDraft } : {}),
        ...(args.mobileClient ? { client: args.mobileClient } : {})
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
}): Promise<MobileNativeChatWriteOutcome> {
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
  clearInput: MobileInputClear | null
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
        ...args.clearInput,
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
