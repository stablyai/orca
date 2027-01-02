import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { AgentStatusEntry, AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { resolveExplicitTerminalTitleAgentType } from '#shared/agent-status/title/terminal-title-agent-type'
import type { KeybindingPlatform } from '#shared/keybindings/types'

const BRACKETED_PASTE_START = '\x1b[200~'
const BRACKETED_PASTE_END = '\x1b[201~'
const NON_TERMINAL_CONTROL_SELECTOR =
  'button, a, input, textarea:not(.xterm-helper-textarea), select, [role="button"], [contenteditable=""], [contenteditable="true"]'

type SelectionCommentEligibilityInput = {
  settingEnabled: boolean
  isChatViewCovered?: boolean
  foregroundAgent?: {
    agent?: AgentType | null
    shellForeground?: boolean
    routingRevoked?: boolean
  } | null
  agentStatus?: Pick<AgentStatusEntry, 'agentType' | 'restoredUnconfirmed'> | null
  launchConfigAgentType?: AgentType | null
  terminalTitle?: string | null
}

/** True only when opt-in selection comments are enabled on an active agent terminal, never ordinary shells. */
export function isSelectionCommentEligibleTerminal(
  input: SelectionCommentEligibilityInput
): boolean {
  if (!input.settingEnabled || input.isChatViewCovered === true) {
    return false
  }
  if (
    input.foregroundAgent?.shellForeground === true ||
    input.foregroundAgent?.routingRevoked === true
  ) {
    return false
  }
  const liveStatusAgent =
    input.agentStatus && input.agentStatus.restoredUnconfirmed !== true
      ? input.agentStatus.agentType
      : null
  const titleAgent = input.terminalTitle
    ? resolveExplicitTerminalTitleAgentType(input.terminalTitle)
    : null
  const candidate =
    input.foregroundAgent?.agent ?? liveStatusAgent ?? input.launchConfigAgentType ?? titleAgent
  return isTuiAgent(candidate)
}

type AgentPermissionWaitInput = Pick<
  AgentStatusEntry,
  'state' | 'restoredUnconfirmed' | 'interactivePrompt' | 'pendingPromptIds' | 'mainAgent'
>

/** True when the agent is waiting on a permission approval or interactive question prompt. */
export function isAgentWaitingOnPromptOrPermission(
  status: AgentPermissionWaitInput | null | undefined
): boolean {
  if (!status || status.restoredUnconfirmed === true) {
    return false
  }
  if (status.state === 'waiting' || status.state === 'blocked') {
    return true
  }
  if (status.mainAgent?.state === 'waiting' || status.mainAgent?.state === 'blocked') {
    return true
  }
  if (status.interactivePrompt) {
    return true
  }
  return (status.pendingPromptIds?.length ?? 0) > 0
}

type ComposerKeyIntentInput = {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  isComposing: boolean
  platform: KeybindingPlatform
  hasComposerTextSelection: boolean
  hasDraftText: boolean
  hasTerminalSelection: boolean
  matchesCopyKeybinding?: boolean
}

type ComposerKeyIntent =
  | { type: 'ignore' }
  | { type: 'native' }
  | { type: 'commit' }
  | { type: 'closePreservingDraft' }
  | { type: 'copyTerminalSelection'; closeEmptyDraft: boolean }

function isStandardTerminalCopyChord(
  input: Pick<
    ComposerKeyIntentInput,
    'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'platform'
  >
): boolean {
  const isC = input.key.toLowerCase() === 'c'
  if (!isC || input.altKey) {
    return false
  }
  if (input.platform === 'darwin') {
    return input.metaKey && !input.ctrlKey && !input.shiftKey
  }
  return input.ctrlKey && !input.metaKey
}

/** Classifies composer keys so copy shortcuts still copy terminal selections while Enter saves and Esc preserves. */
export function resolveComposerKeyIntent(input: ComposerKeyIntentInput): ComposerKeyIntent {
  if (input.isComposing) {
    return { type: 'ignore' }
  }
  if (
    (input.matchesCopyKeybinding === true || isStandardTerminalCopyChord(input)) &&
    !input.hasComposerTextSelection &&
    input.hasTerminalSelection
  ) {
    return {
      type: 'copyTerminalSelection',
      closeEmptyDraft: !input.hasDraftText
    }
  }
  if (
    input.key === 'Escape' &&
    !input.metaKey &&
    !input.ctrlKey &&
    !input.altKey &&
    !input.shiftKey
  ) {
    return { type: 'closePreservingDraft' }
  }
  if (
    input.key === 'Enter' &&
    !input.metaKey &&
    !input.ctrlKey &&
    !input.altKey &&
    !input.shiftKey
  ) {
    return { type: 'commit' }
  }
  return { type: 'native' }
}

type EnterTargetElementLike = {
  closest?: (selector: string) => unknown
}

type TerminalContainerLike<TNode> = {
  contains(node: TNode): boolean
}

function isTargetElementLike(value: unknown): value is EnterTargetElementLike {
  return typeof value === 'object' && value !== null
}

/** Restricts Enter submission to xterm input targets, never comment overlay controls or buttons. */
export function isTerminalEnterInputTarget<TNode>(
  target: TNode,
  terminalElement: TerminalContainerLike<TNode> | null | undefined
): boolean {
  if (!terminalElement || !isTargetElementLike(target)) {
    return false
  }
  if (typeof target.closest === 'function') {
    if (target.closest('[data-terminal-selection-comments-ui]')) {
      return false
    }
    if (target.closest(NON_TERMINAL_CONTROL_SELECTOR)) {
      return false
    }
  }
  return terminalElement.contains(target)
}

type TerminalEnterSubmitInput = {
  eligible: boolean
  pendingCommentCount: number
  composerOpen: boolean
  submissionInFlight: boolean
  hasExternalModalOrOverlay: boolean
  agentWaitingOnPromptOrPermission: boolean
  event: {
    key: string
    code?: string
    shiftKey: boolean
    altKey: boolean
    ctrlKey: boolean
    metaKey: boolean
    repeat?: boolean
    isComposing?: boolean
  }
}

/** True only for a plain Enter in a safe agent terminal with pending comments ready to send. */
export function shouldSubmitPendingCommentsOnTerminalEnter(
  input: TerminalEnterSubmitInput
): boolean {
  if (
    !input.eligible ||
    input.pendingCommentCount <= 0 ||
    input.composerOpen ||
    input.submissionInFlight ||
    input.hasExternalModalOrOverlay ||
    input.agentWaitingOnPromptOrPermission
  ) {
    return false
  }
  const { event } = input
  if (event.repeat || event.isComposing) {
    return false
  }
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
    return false
  }
  return event.key === 'Enter' || event.code === 'NumpadEnter'
}

export type PendingCommentSubmitGuardSnapshot = {
  paneKey: string
  ptyId: string | null
  providerSessionId: string | null
  paneMounted: boolean
  isAgentForeground: boolean
  isPtyLocked: boolean
  agentWaitingOnPromptOrPermission: boolean
  hasExternalModalOrOverlay: boolean
}

/** Aborts sending Enter after paste if the session/foreground changed, mobile locked PTY, or a dialog appeared. */
export function shouldAbortPendingCommentSubmitAfterPaste(
  before: PendingCommentSubmitGuardSnapshot,
  after: PendingCommentSubmitGuardSnapshot
): boolean {
  return (
    !before.isAgentForeground ||
    !after.paneMounted ||
    !after.isAgentForeground ||
    after.isPtyLocked ||
    after.agentWaitingOnPromptOrPermission ||
    after.hasExternalModalOrOverlay ||
    after.paneKey !== before.paneKey ||
    after.ptyId !== before.ptyId ||
    after.providerSessionId !== before.providerSessionId
  )
}

export type PromptPresenceState = {
  charCount: number
  inBracketedPaste: boolean
  pendingEscapeTail: string
  lastChunkResetPrompt: boolean
}

export function createInitialPromptPresenceState(): PromptPresenceState {
  return {
    charCount: 0,
    inBracketedPaste: false,
    pendingEscapeTail: '',
    lastChunkResetPrompt: false
  }
}

export function hasPromptPresence(state: PromptPresenceState): boolean {
  return state.charCount > 0
}

function isPrintableCodePoint(codePoint: number): boolean {
  return codePoint >= 0x20 && (codePoint < 0x7f || codePoint >= 0xa0)
}

function consumeEscapeSequenceLength(
  text: string,
  start: number
): { length: number; isDeleteKey: boolean } {
  const next = text.charCodeAt(start + 1)
  if (Number.isNaN(next)) {
    return { length: 1, isDeleteKey: false }
  }
  // CSI sequence: ESC [ <params> <intermediate> <final 0x40..0x7E>
  if (next === 0x5b) {
    let cursor = start + 2
    while (cursor < text.length) {
      const byte = text.charCodeAt(cursor)
      if (byte >= 0x40 && byte <= 0x7e) {
        const sequence = text.slice(start, cursor + 1)
        return { length: cursor - start + 1, isDeleteKey: sequence === '\x1b[3~' }
      }
      cursor += 1
    }
    return { length: text.length - start, isDeleteKey: false }
  }
  // SS3 sequence: ESC O <final>
  if (next === 0x4f) {
    return { length: Math.min(3, text.length - start), isDeleteKey: false }
  }
  // OSC sequence: ESC ] ... BEL or ST
  if (next === 0x5d) {
    let cursor = start + 2
    while (cursor < text.length) {
      if (text.charCodeAt(cursor) === 0x07) {
        return { length: cursor - start + 1, isDeleteKey: false }
      }
      if (text.charCodeAt(cursor) === 0x1b && text.charCodeAt(cursor + 1) === 0x5c) {
        return { length: cursor - start + 2, isDeleteKey: false }
      }
      cursor += 1
    }
    return { length: text.length - start, isDeleteKey: false }
  }
  return { length: 2, isDeleteKey: false }
}

/** Tracks remaining prompt length without truncation, including bracketed paste payloads while ignoring nav escapes. */
export function updatePromptPresence(
  previous: PromptPresenceState,
  data: string
): PromptPresenceState {
  if (!data) {
    return previous.lastChunkResetPrompt ? { ...previous, lastChunkResetPrompt: false } : previous
  }
  const combined = previous.pendingEscapeTail ? previous.pendingEscapeTail + data : data
  let charCount = previous.charCount
  let inBracketedPaste = previous.inBracketedPaste
  let pendingEscapeTail = ''
  let lastChunkResetPrompt = false
  let index = 0

  while (index < combined.length) {
    const code = combined.charCodeAt(index)
    if (inBracketedPaste) {
      if (code === 0x1b) {
        const remaining = combined.slice(index)
        if (remaining.startsWith(BRACKETED_PASTE_END)) {
          inBracketedPaste = false
          index += BRACKETED_PASTE_END.length
          continue
        }
        if (BRACKETED_PASTE_END.startsWith(remaining)) {
          pendingEscapeTail = remaining
          break
        }
      }
      const codePoint = combined.codePointAt(index) ?? code
      const step = codePoint > 0xffff ? 2 : 1
      if (isPrintableCodePoint(codePoint)) {
        charCount += 1
      }
      index += step
      continue
    }

    if (code === 0x1b) {
      const remaining = combined.slice(index)
      if (remaining.startsWith(BRACKETED_PASTE_START)) {
        inBracketedPaste = true
        index += BRACKETED_PASTE_START.length
        continue
      }
      if (BRACKETED_PASTE_START.startsWith(remaining)) {
        pendingEscapeTail = remaining
        break
      }
      const escaped = consumeEscapeSequenceLength(combined, index)
      if (escaped.isDeleteKey) {
        charCount = Math.max(0, charCount - 1)
      }
      index += escaped.length
      continue
    }

    if (code === 0x0d || code === 0x0a || code === 0x03 || code === 0x15) {
      charCount = 0
      lastChunkResetPrompt = true
      index += 1
      continue
    }
    if (code === 0x7f || code === 0x08 || code === 0x17) {
      charCount = Math.max(0, charCount - 1)
      index += 1
      continue
    }
    const codePoint = combined.codePointAt(index) ?? code
    const step = codePoint > 0xffff ? 2 : 1
    if (isPrintableCodePoint(codePoint)) {
      charCount += 1
    }
    index += step
  }

  return { charCount, inBracketedPaste, pendingEscapeTail, lastChunkResetPrompt }
}
