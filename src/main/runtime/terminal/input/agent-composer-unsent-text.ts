import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { antigravityComposerHoldsDraft } from '../../../../shared/terminal/input/antigravity-composer'
import { readKimiComposerDraft } from '../../../../shared/terminal/input/kimi-composer'
import {
  miniMaxCodeProjectedDraftHolds,
  readMiniMaxCodeComposerDraft
} from '../../../../shared/terminal/input/minimax-code-composer'
import { readOmpComposerDraft } from '../../../../shared/terminal/input/omp-composer'
import { openCodeComposerHoldsDraft } from '../../../../shared/terminal/input/opencode-composer'
import {
  isExtensionFramedPiComposerEmptyToCursor,
  piComposerHoldsDraft
} from '../../../../shared/terminal/input/pi-composer'
import {
  claudeComposerSuggestion,
  detectTerminalComposerDraft,
  isClaudeComposerStart,
  readTerminalComposerTypedText,
  type TerminalCursorContext
} from '../../../../shared/terminal/input/terminal-composer-draft'
import type { RuntimeTerminalProjection } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { providerVisibleScreenHasComposerDraft } from './agent-composer-draft-reader'

/** Whether the composer holds text the person has not sent. A placeholder or dim suggestion is not theirs. */
export function agentComposerHoldsUnsentText(
  context: TerminalCursorContext | null,
  agent: TerminalAgent | null
): boolean {
  // Why: OpenCode, Pi, OMP, Kimi, and Antigravity use custom or ASCII `>` composers outside `❯`/`›`/`»`.
  if (context && (agent === 'opencode' || agent === 'opencode2')) {
    return openCodeComposerHoldsDraft(context)
  }
  if (context && agent === 'pi') {
    return piComposerHoldsDraft(context)
  }
  if (context && agent === 'antigravity') {
    return antigravityComposerHoldsDraft(context)
  }
  const agentDraft =
    agent === 'omp'
      ? readOmpComposerDraft(context)
      : agent === 'kimi'
        ? readKimiComposerDraft(context)
        : agent === 'minimax-code'
          ? readMiniMaxCodeComposerDraft(context)
          : null
  const typed = agentDraft ?? readTerminalComposerTypedText(context)
  if (agent === 'claude' && context && typed === '') {
    return claudeComposerSuggestion(context) === 'ambiguous'
  }
  // Why the fallback: a Codex draft taller than its composer reads as null typed text (#51750).
  return Boolean(
    typed ?? (agent === 'codex' ? detectTerminalComposerDraft(context)?.text : undefined)
  )
}

/** `agentComposerHoldsUnsentText` for a refusal with no time limit: text right of the cursor may be
 *  a suggestion, which NO_COLOR paints without its dim. */
export function agentComposerHoldsTextAtCursor(
  context: TerminalCursorContext | null,
  agent: TerminalAgent | null
): boolean {
  // A colored frame distinguishes Ctrl+A in Claude from a possible NO_COLOR suggestion.
  if (
    agent === 'claude' &&
    context?.rowsBelowCustomForeground?.[0] &&
    isClaudeComposerStart(context)
  ) {
    return Boolean(readTerminalComposerTypedText(context))
  }
  return agentComposerHoldsUnsentText(
    context && { ...context, afterCursor: '', rawAfterCursor: '' },
    agent
  )
}

/** The cursor to look for a draft at; null in a box Pi reports empty whose rows an extension draws.
 *  Why only when no text shows down to the cursor: a clipboard paste lands after Pi's empty report. */
export function composerDraftCursor(
  context: TerminalCursorContext | null,
  reportedDraft: boolean | undefined
): TerminalCursorContext | null {
  return reportedDraft === false && context && isExtensionFramedPiComposerEmptyToCursor(context)
    ? null
    : context
}

/** `agentComposerHoldsUnsentText` for a provider snapshot, which has no live cursor context; null when it can't tell. */
export function providerScreenHoldsUnsentText(
  screen: RuntimeTerminalProjection | null,
  agent: TerminalAgent | null,
  isAntigravity: boolean
): boolean | null {
  if (!screen) {
    return null
  }
  if (isAntigravity) {
    return providerVisibleScreenHasComposerDraft(screen, agent, true, false)
  }
  if (agent === 'claude' && screen.claudeSuggestion === 'ambiguous' && screen.draft === undefined) {
    return null
  }
  const holds =
    agent === 'minimax-code' ? miniMaxCodeProjectedDraftHolds(screen.draft) : Boolean(screen.draft)
  // Why null: a daemon too old to send `composerDraft` reports suggestions as `draft` too.
  return holds && screen.composerDraft === undefined ? null : holds
}
