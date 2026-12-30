import { isOpenCodeNativeTitle } from '../../../../shared/agent-status/title/providers/opencode-terminal-title'
import { isQoderComposerReady } from './qoder-terminal-readiness'
import { memoizeTitleClassification } from '../../../../shared/agent-status/title/terminal-title-classification-memo'
import { detectAgentStatusFromTitle } from '../../../../shared/agent-status/title/agent-title-status'
import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import type { RuntimeTerminalWaitBlockedReason } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { TerminalCursorContext } from '../../../../shared/terminal/input/terminal-composer-draft'
import {
  evaluateAgentStateRules,
  hasQuietReadyRules,
  holdsReadyTextToQuiet,
  type AgentStateVerdict
} from '../../agent-state-rules/agent-state-rules-engine'
import { findPromptAnchorIndexes } from '../../agent-state-rules/agent-state-text-anchors'
import { showsIdleTitleAnchor } from '../../agent-state-rules/agent-state-title-anchors'
import { compiledFromActiveAgentStateRules } from '../../agent-state-rules/active-agent-state-rules'
import {
  findTerminalWaitBlockedSignal,
  isSettledAfter,
  isUnblockedAfter
} from '../../agent-state-rules/blocked-text-layer'
import { detectAntigravityAnnouncementBlockedReason } from './antigravity-readiness-screen'
import type { AskWaitText, WaitTailText } from './wait-text-questions'

// Include Orca ready titles and agents that state rest in words.
const EXPLICIT_IDLE_TITLE_RE = /(^|\s)(ready|idle|done)(\s|$|[.!?])/i

function computeExplicitIdleStatusFromTitle(title: string): AgentStatus | null {
  const status = detectAgentStatusFromTitle(title)
  // Agent-name launch titles such as Codex YOLO do not prove readiness.
  return status === 'idle' && (EXPLICIT_IDLE_TITLE_RE.test(title) || showsIdleTitleAnchor(title))
    ? 'idle'
    : null
}

/** Polls and repaints repeat unchanged titles; memoize per rule set so reloads invalidate classification. */
const explicitIdleTitleMemo = compiledFromActiveAgentStateRules(() =>
  memoizeTitleClassification(computeExplicitIdleStatusFromTitle)
)

export function detectExplicitIdleStatusFromTitle(title: string): AgentStatus | null {
  return explicitIdleTitleMemo()(title)
}

export function isKnownReadyPromptPreview(preview: string): boolean {
  const normalized = preview.toLowerCase()
  return isUnblockedAfter(normalized, findPromptAnchorIndexes(normalized).ready)
}

/** Codex 0.157 discards input behind its provisional startup header; hold anchors veto ready text. */
export function isKnownReadyPromptSettled(preview: string): boolean {
  return showsSettledReadyPrompt(preview.toLowerCase())
}

function showsSettledReadyPrompt(normalized: string): boolean {
  return isSettledAfter(normalized, findPromptAnchorIndexes(normalized).ready)
}

/** Agent screen refusals also veto shared text. Quiet-only rules settle here only without an output clock; clocked panes use isQuietReadyScreenBody. */
export function isKnownReadyPromptBody(
  askText: AskWaitText,
  agent: TuiAgent | null,
  readScreenLines: () => readonly string[] | null,
  hasOutputClock: boolean,
  readCursor?: (rowsAroundCursor: number) => TerminalCursorContext | null,
  readHermesGhostSuggestionReady?: () => boolean
): boolean {
  if (agent === 'qoder' || agent === 'qoder-cn') {
    return isQoderComposerReady(readScreenLines(), readCursor)
  }
  // With an output clock, this agent settles only after quiet.
  if (hasOutputClock && holdsReadyTextToQuiet(agent)) {
    return false
  }
  const ruled = evaluateAgentStateRules(agent, {
    readScreenLines,
    askText,
    hasOutputClock
  })
  if (ruled !== null) {
    if (isStrongIdle(ruled) && (!ruled.requiresQuiet || !hasOutputClock)) {
      return true
    }
    return agent === 'hermes' && readHermesGhostSuggestionReady?.() === true
  }
  return askText(showsSettledReadyPrompt)
}

/** Mid-turn ready screens/text require quiet. Require Muse identity so pasted transcripts and pagers cannot settle unknown panes. */
export function isQuietReadyScreenBody(
  askText: AskWaitText,
  agent: TuiAgent | null,
  readScreenLines: () => readonly string[] | null
): boolean {
  if (hasQuietReadyRules(agent)) {
    const ruled = evaluateAgentStateRules(agent, {
      readScreenLines,
      askText
    })
    return ruled !== null && isStrongIdle(ruled) && ruled.requiresQuiet
  }
  if (agent !== null && agent !== 'muse') {
    return false
  }
  // The tail ignores cursor moves, so a Muse notice drawn above the composer erases the header from it.
  return (
    askText(showsMuseReadyPrompt) ||
    (agent === 'muse' && isMuseReadyPromptPreview(readScreenLines()?.join('\n') ?? ''))
  )
}

export function isStrongIdle(
  verdict: AgentStateVerdict
): verdict is Extract<AgentStateVerdict, { state: 'idle' }> {
  return verdict.state === 'idle' && verdict.strength === 'strong'
}

export function isMuseReadyPromptPreview(preview: string): boolean {
  return showsMuseReadyPrompt(preview.toLowerCase())
}

function showsMuseReadyPrompt(normalized: string): boolean {
  return isUnblockedAfter(normalized, findMuseReadyPromptIndex(normalized))
}

export function detectTerminalWaitBlockedReason(
  preview: string
): RuntimeTerminalWaitBlockedReason | null {
  return findBlockedReason(preview.toLowerCase())
}

function showsBlockedSignal(normalized: string): boolean {
  return findTerminalWaitBlockedSignal(normalized) !== null
}

function findBlockedReason(normalized: string): RuntimeTerminalWaitBlockedReason | null {
  return findActionableTerminalWaitBlockedSignal(normalized)?.reason ?? null
}

/** The tail's own blocked reason, before any screen clears it. */
export function readBlockedReasonOfTail(
  tail: WaitTailText
): RuntimeTerminalWaitBlockedReason | null {
  return tail.askRecent(showsBlockedSignal) ? tail.ask(findBlockedReason) : null
}

/** Readiness-only blocked reason: blocking dialogs plus agy's dismissible announcement card (#51191). */
export function detectTuiIdleBlockedReason(
  text: string,
  agent: TuiAgent | null,
  screenLines?: readonly string[] | null
): RuntimeTerminalWaitBlockedReason | null {
  return (
    detectTerminalWaitBlockedReason(text) ??
    (agent === 'antigravity' || agent === null
      ? detectAntigravityAnnouncementBlockedReason(screenLines ?? null, text)
      : null)
  )
}

export function findActionableTerminalWaitBlockedSignal(
  normalized: string
): { reason: RuntimeTerminalWaitBlockedReason; index: number } | null {
  const blockedSignal = findTerminalWaitBlockedSignal(normalized)
  if (blockedSignal === null) {
    return null
  }
  const dismissedModalIndex = findDismissedStartupModalIndex(normalized)
  // A later live prompt dismisses the modal even mid-turn; Cursor never titles itself idle.
  return dismissedModalIndex !== null && dismissedModalIndex > blockedSignal.index
    ? null
    : blockedSignal
}

// Live idle/busy prompts supersede startup modals; Muse still needs anchors outside agent-state-rules.
function findDismissedStartupModalIndex(normalized: string): number | null {
  const live = findPromptAnchorIndexes(normalized).live
  const muse = findMuseReadyPromptIndex(normalized)
  return live === null || muse === null ? (live ?? muse) : Math.max(live, muse)
}

type WaitPermissionFacts = {
  waitBlockedAt: number | null
  title: string | null
  titleStatus: AgentStatus | null
  titleStatusIsLive: boolean
}

/** {@link rankWaitPermission} for a terminal whose text has not been judged yet. */
export function resolveAuthoritativeWaitPermission(
  terminal: WaitPermissionFacts & { waitText: string },
  explicitStatus: { status: AgentStatus; updatedAt: number } | null,
  lifecycle: { status: AgentStatus | null; updatedAt: number } | null | undefined,
  observedOnScreen = false
): RuntimeTerminalWaitBlockedReason | null {
  return rankWaitPermission(
    detectTerminalWaitBlockedReason(terminal.waitText),
    terminal,
    explicitStatus,
    lifecycle,
    observedOnScreen
  )
}

/** Combines tail/screen blocked text, live title, hook and lifecycle timestamps into a permission verdict. */
export function rankWaitPermission(
  blockedByWaitText: RuntimeTerminalWaitBlockedReason | null,
  terminal: WaitPermissionFacts,
  explicitStatus: { status: AgentStatus; updatedAt: number } | null,
  lifecycle: { status: AgentStatus | null; updatedAt: number } | null | undefined,
  observedOnScreen = false
): RuntimeTerminalWaitBlockedReason | null {
  if (!blockedByWaitText) {
    return null
  }
  const liveTitleClearsBlockedText =
    terminal.titleStatusIsLive &&
    terminal.titleStatus !== null &&
    terminal.titleStatus !== 'permission' &&
    (!observedOnScreen ||
      terminal.titleStatus !== 'idle' ||
      detectExplicitIdleStatusFromTitle(terminal.title ?? '') === 'idle') &&
    !isOpenCodeNativeTitle(terminal.title) &&
    blockedByWaitText !== 'agent-approval-prompt'
  if (liveTitleClearsBlockedText && lifecycle?.status !== terminal.titleStatus) {
    return null
  }
  if (blockedByWaitText === 'agent-approval-prompt') {
    return blockedByWaitText
  }
  const newestPermissionAt = Math.max(
    explicitStatus?.status === 'permission' ? explicitStatus.updatedAt : -1,
    lifecycle?.status === 'permission' ? lifecycle.updatedAt : -1,
    terminal.waitBlockedAt ?? -1
  )
  const newestClearAt = Math.max(
    explicitStatus && explicitStatus.status !== 'permission' ? explicitStatus.updatedAt : -1,
    lifecycle?.status && lifecycle.status !== 'permission' ? lifecycle.updatedAt : -1
  )
  return (observedOnScreen && newestClearAt < 0) ||
    (newestPermissionAt >= 0 && newestPermissionAt >= newestClearAt)
    ? blockedByWaitText
    : null
}

// Muse keeps its bare-cwd OSC title; its composer (❯ under a rule, labeled "voice input" only where voice exists) proves readiness.
const MUSE_COMPOSER_RE = /\u2500\u2500\s*\u276F/

export const MUSE_HEADER = 'muse code'

function findMuseReadyPromptIndex(normalized: string): number | null {
  const headerIndex = normalized.lastIndexOf(MUSE_HEADER)
  if (headerIndex === -1) {
    return null
  }
  const segment = normalized.slice(headerIndex)
  const voiceComposer =
    segment.includes('voice') && segment.includes('input') && segment.includes('❯')
  return voiceComposer || MUSE_COMPOSER_RE.test(segment) ? headerIndex : null
}
