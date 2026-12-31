import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { antigravityComposerHoldsDraft } from '#shared/terminal/input/antigravity-composer'
import { readKimiComposerDraft } from '#shared/terminal/input/kimi-composer'
import {
  miniMaxCodeProjectedDraftHolds,
  readMiniMaxCodeComposerDraft
} from '#shared/terminal/input/minimax-code-composer'
import { readOmpComposerDraft } from '#shared/terminal/input/omp-composer'
import { openCodeComposerHoldsDraft } from '#shared/terminal/input/opencode-composer'
import {
  isExtensionFramedPiComposerEmptyToCursor,
  piComposerHoldsDraft
} from '#shared/terminal/input/pi-composer'
import {
  detectTerminalComposerDraft,
  readTerminalComposerTypedText,
  type TerminalCursorContext
} from '#shared/terminal/input/terminal-composer-draft'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import { providerVisibleScreenHasComposerDraft } from './agent-composer-draft-reader'
import { vibeComposerHasDraft } from './vibe-held-paste'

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
  if (
    context &&
    agent === 'mistral-vibe' &&
    vibeComposerHasDraft([...context.rows, ...context.rowsBelow])
  ) {
    return true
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
  if (typed !== null) {
    return typed !== ''
  }
  // Why the fallback: a draft taller than its composer reads as null typed text (#51750).
  const painted = detectTerminalComposerDraft(context)
  return painted?.scrolledText !== undefined || (agent === 'codex' && Boolean(painted?.text))
}

/** `agentComposerHoldsUnsentText` for a refusal with no time limit: text right of the cursor may be
 *  a suggestion, which NO_COLOR paints without its dim. */
export function agentComposerHoldsTextAtCursor(
  context: TerminalCursorContext | null,
  agent: TerminalAgent | null
): boolean {
  // Why both reads: only the whole row tells a wrapped suggestion in an unfocused box from a draft.
  return (
    agentComposerHoldsUnsentText(context, agent) &&
    agentComposerHoldsUnsentText(
      context && { ...context, afterCursor: '', rawAfterCursor: '' },
      agent
    )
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
  screen: Pick<
    RuntimeVisibleTerminalState,
    'lines' | 'draft' | 'composerDraft' | 'composerScrolledPart'
  > | null,
  agent: TerminalAgent | null,
  isAntigravity: boolean
): boolean | null {
  if (!screen) {
    return null
  }
  if (isAntigravity) {
    return providerVisibleScreenHasComposerDraft(screen, agent, true, false)
  }
  if (screen.composerScrolledPart !== undefined) {
    return true
  }
  if (agent === 'mistral-vibe' && vibeComposerHasDraft(screen.lines)) {
    return true
  }
  const holds =
    agent === 'minimax-code' ? miniMaxCodeProjectedDraftHolds(screen.draft) : Boolean(screen.draft)
  // Why null: a daemon too old to send `composerDraft` reports suggestions as `draft` too.
  return holds && screen.composerDraft === undefined ? null : holds
}
