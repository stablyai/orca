import { escapeRegex } from '#shared/text/regex-escaping'
import {
  CHINESE_TRUST_CHOICE_RE,
  CHINESE_TRUST_EXIT_RE,
  findActiveChineseTrustExit
} from '../terminal/wait/qoder-terminal-readiness'
import { findStartupDialogBlockedSignals } from '../terminal/wait/startup-dialog-blocked-signals'
import { startOfLastNonBlankLines } from '../terminal/wait/terminal-wait-tail-window'
import { compiledFromActiveAgentStateRules } from './active-agent-state-rules'
import {
  blockedAnchorLiterals,
  findBlockedAnchorSignals,
  showsHoldAnchor,
  type BlockedTextSignal
} from './agent-state-text-anchors'

const CODEBUDDY_TRUST_FOOTER_RE =
  /4\. no, exit \(escape\)\s*\u2502[\s\u2502]*enter to confirm \u00b7 esc to exit[\s\u2502\u2570\u2500\u256f]*$/
const CHINESE_TRUST_QUESTION_RE = /\u4f60\s*\u4fe1\s*\u4efb\s*\u6b64\s*\u6587\s*\u4ef6\s*\u5939/g

// Any pane can contain another agent's dialog; the latest live blocker wins.

const BUILT_IN_SENTINEL_RE =
  /update available|new\s*vibe\s*release|choose working directory to|codex just got an upgrade|available\s*\u00B7|esc\s*skip|enter\s*(?:confirm|continue)\s*\u00B7|enter\/esc\s*(?:continue|confirm)|hooks need review|do you trust|trust this|trust folder only|trusted workspace|\u4f60\u4fe1\u4efb\u6b64\u6587\u4ef6\u5939|\u4e0d\u4fe1\u4efb\u5e76\u9000\u51fa[^\S\r\n\u2028\u2029]*(?:[\u2502\u2503\u2551|][^\S\r\n\u2028\u2029]*)?$|press enter to (?:confirm|continue|view|insert)|press t to trust|new\s*mcp\s*servers?\s*found|custom\s*api\s*key|bypass\s*permissions\s*mode|external\s*claude\.md|turn\s*on\s*code\s*mode|permission required|requires permission|allow once|allow always/

/** Cheap negative test; identity remains stable until rules change for caller caches. */
export const terminalWaitBlockedSentinelRe = compiledFromActiveAgentStateRules(
  () =>
    new RegExp(
      [BUILT_IN_SENTINEL_RE.source, ...blockedAnchorLiterals().map(escapeRegex)].join('|'),
      'im'
    )
)

// Restrict to the screen bottom: answered dialogs and quoted prompts remain in scrollback.
// Twelve lines cover 4–8-line Codex dialogs plus wrapped commands/hooks.
const LIVE_PROMPT_TAIL_LINES = 12

/** `wholeText` scans every line: a grid holds only what is painted, and a tall dialog's keyword sits above the window. */
export function findTerminalWaitBlockedSignal(
  fullTail: string,
  options: { wholeText?: boolean; ignoreChineseTrust?: boolean } = {}
): BlockedTextSignal | null {
  const windowStart = options.wholeText
    ? 0
    : startOfLastNonBlankLines(fullTail, LIVE_PROMPT_TAIL_LINES)
  const normalized = windowStart === 0 ? fullTail : fullTail.slice(windowStart)
  if (!terminalWaitBlockedSentinelRe().test(normalized)) {
    return null
  }
  const signal = findBlockedSignalInLiveWindow(normalized, options.ignoreChineseTrust)
  // Convert the live-window index to full-tail coordinates for ready-header comparison.
  return signal === null ? null : { ...signal, index: signal.index + windowStart }
}

export function isUnblockedAfter(normalized: string, readyIndex: number | null): boolean {
  if (readyIndex === null) {
    return false
  }
  const blockedSignal = findTerminalWaitBlockedSignal(normalized)
  return blockedSignal === null || blockedSignal.index <= readyIndex
}

export function isSettledAfter(normalized: string, readyIndex: number | null): boolean {
  return isUnblockedAfter(normalized, readyIndex) && !showsHoldAnchor(normalized)
}

function findBlockedSignalInLiveWindow(
  normalized: string,
  ignoreChineseTrust = false
): BlockedTextSignal | null {
  const candidates = findStartupDialogBlockedSignals(normalized)
  const trustIndex = Math.max(
    normalized.lastIndexOf('do you trust'),
    normalized.lastIndexOf('trust this'),
    normalized.lastIndexOf('trusted workspace')
  )
  const trustSegment = trustIndex === -1 ? '' : normalized.slice(trustIndex)
  if (
    trustIndex !== -1 &&
    (trustSegment.includes('workspace') ||
      trustSegment.includes('folder') ||
      trustSegment.includes('directory') ||
      trustSegment.includes('repo'))
  ) {
    // Workspace-trust wording identifies no particular agent.
    candidates.push({ reason: 'agent-trust-workspace', index: trustIndex })
  }
  // CodeBuddy's trust question sits above the live window. Only its boxed menu ends this way.
  const codeBuddyTrustIndex = normalized.lastIndexOf('1. trust folder only (')
  if (
    codeBuddyTrustIndex !== -1 &&
    CODEBUDDY_TRUST_FOOTER_RE.test(normalized.slice(codeBuddyTrustIndex))
  ) {
    candidates.push({ reason: 'agent-trust-workspace', index: codeBuddyTrustIndex })
  }
  // Qoder's Chinese folder-trust dialog; require an active exit and never pair across an earlier menu.
  const exit = ignoreChineseTrust ? -1 : findActiveChineseTrustExit(normalized)
  if (exit !== -1) {
    const prefix = normalized.slice(0, exit)
    const prevExit = [...prefix.matchAll(CHINESE_TRUST_EXIT_RE)].at(-1)
    const menuStart = prevExit ? prevExit.index + prevExit[0].length : 0
    const menuHead = prefix.slice(menuStart)
    const anchor =
      [...menuHead.matchAll(CHINESE_TRUST_QUESTION_RE)].at(-1) ??
      [...menuHead.matchAll(CHINESE_TRUST_CHOICE_RE)].at(-1)
    if (anchor) {
      candidates.push({ reason: 'agent-trust-workspace', index: menuStart + anchor.index })
    }
  }
  const interactivePromptIndex = Math.max(
    normalized.lastIndexOf('press enter to confirm'),
    normalized.lastIndexOf('press enter to continue'),
    normalized.lastIndexOf('press enter to view'),
    normalized.lastIndexOf('press enter to insert'),
    normalized.lastIndexOf('press t to trust')
  )
  const interactivePromptContext =
    interactivePromptIndex === -1
      ? ''
      : normalized.slice(Math.max(0, interactivePromptIndex - 600), interactivePromptIndex + 200)
  // Codex in scrollback widens dialog detection but cannot identify the pane's agent.
  const hasInteractiveDialogContext =
    interactivePromptContext.includes('codex') ||
    interactivePromptContext.includes('permission') ||
    interactivePromptContext.includes('sandbox') ||
    interactivePromptContext.includes('trust') ||
    interactivePromptContext.includes('hook')
  if (interactivePromptIndex !== -1 && hasInteractiveDialogContext) {
    const contextStart = Math.max(0, interactivePromptIndex - 600)
    const hasSpecificPromptInContext = candidates.some(
      (candidate) => candidate.index >= contextStart && candidate.index <= interactivePromptIndex
    )
    if (!hasSpecificPromptInContext) {
      candidates.push({ reason: 'agent-interactive-prompt', index: interactivePromptIndex })
    }
  }
  candidates.push(...findBlockedAnchorSignals(normalized))
  const permissionPromptIndex = Math.max(
    normalized.lastIndexOf('permission required'),
    normalized.lastIndexOf('requires permission')
  )
  if (permissionPromptIndex !== -1) {
    const permissionSegment = normalized.slice(permissionPromptIndex, permissionPromptIndex + 1_500)
    const decisionCount = ['allow once', 'allow always', 'reject', 'deny'].filter((choice) =>
      permissionSegment.includes(choice)
    ).length
    if (decisionCount >= 2) {
      // Named choices identify no agent; retain the old codex-* alias for mixed-version receipts.
      // Additive member: RuntimeTerminalWaitBlockedReason has no exhaustive consumers.
      candidates.push({ reason: 'agent-interactive-prompt', index: permissionPromptIndex })
    }
  }
  return candidates.length > 0
    ? candidates.reduce((latest, candidate) =>
        candidate.index > latest.index ? candidate : latest
      )
    : null
}
