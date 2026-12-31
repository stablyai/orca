import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { AgentStatusEntry, AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { resolveExplicitTerminalTitleAgentType } from '#shared/agent-status/title/terminal-title-agent-type'
import type { KeybindingPlatform } from '#shared/keybindings/types'
import { appendTypedDraftText } from '../input/draft/typed-draft-text'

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
  agentWaitingOnPromptOrPermission: boolean
  hasExternalModalOrOverlay: boolean
}

/** Aborts sending Enter after paste if the session changed or a permission dialog appeared mid-submit. */
export function shouldAbortPendingCommentSubmitAfterPaste(
  before: PendingCommentSubmitGuardSnapshot,
  after: PendingCommentSubmitGuardSnapshot
): boolean {
  return (
    !after.paneMounted ||
    after.agentWaitingOnPromptOrPermission ||
    after.hasExternalModalOrOverlay ||
    after.paneKey !== before.paneKey ||
    after.ptyId !== before.ptyId ||
    after.providerSessionId !== before.providerSessionId
  )
}

const TYPED_PROMPT_DRAFT_LIMIT = 128

/** Tracks whether the user currently has typed prompt text waiting before the cursor in the terminal. */
export function updateTypedPromptDraftPresence(currentDraft: string, data: string): string {
  if (!data) {
    return currentDraft
  }
  if (data === '\r' || data === '\n' || data === '\x03' || data === '\x15') {
    return ''
  }
  return appendTypedDraftText(currentDraft, data, TYPED_PROMPT_DRAFT_LIMIT)
}
