import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { antigravityComposerHoldsDraft } from '../../../../shared/terminal/input/antigravity-composer'
import { readOmpComposerDraft } from '../../../../shared/terminal/input/omp-composer'
import { openCodeComposerHoldsDraft } from '../../../../shared/terminal/input/opencode-composer'
import { piComposerHoldsDraft } from '../../../../shared/terminal/input/pi-composer'
import {
  detectTerminalComposerDraft,
  readTerminalComposerTypedText,
  type TerminalCursorContext
} from '../../../../shared/terminal/input/terminal-composer-draft'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import { providerVisibleScreenHasComposerDraft } from './agent-composer-draft-reader'

// Claude's footer while `/voice tap` records: the words are still dim and no key is pressed.
const CLAUDE_TAP_RECORDING_FOOTER = 'REC · tap to send'

/** Whether the composer holds text the person has not sent. A placeholder or dim suggestion is not theirs. */
export function agentComposerHoldsUnsentText(
  context: TerminalCursorContext | null,
  agent: TerminalAgent | null
): boolean {
  if (
    agent === 'claude' &&
    context?.rowsBelow.some((row) => row.includes(CLAUDE_TAP_RECORDING_FOOTER))
  ) {
    return true
  }
  // Why: OpenCode, Pi, OMP, and Antigravity use custom or ASCII `>` composers outside `❯`/`›`/`»`.
  if (context && (agent === 'opencode' || agent === 'opencode2')) {
    return openCodeComposerHoldsDraft(context)
  }
  if (context && agent === 'pi') {
    return piComposerHoldsDraft(context)
  }
  if (context && agent === 'antigravity') {
    return antigravityComposerHoldsDraft(context)
  }
  const ompDraft = agent === 'omp' ? readOmpComposerDraft(context) : null
  const typed = ompDraft ?? readTerminalComposerTypedText(context)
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
  return agentComposerHoldsUnsentText(
    context && { ...context, afterCursor: '', rawAfterCursor: '' },
    agent
  )
}

/** `agentComposerHoldsUnsentText` for a provider snapshot, which has no live cursor context; null when it can't tell. */
export function providerScreenHoldsUnsentText(
  screen: Pick<RuntimeVisibleTerminalState, 'lines' | 'draft' | 'composerDraft'> | null,
  isAntigravity: boolean
): boolean | null {
  if (!screen) {
    return null
  }
  if (isAntigravity) {
    return providerVisibleScreenHasComposerDraft(screen, true, false)
  }
  // Why null: a daemon too old to send `composerDraft` reports dim suggestions as `draft` too.
  return screen.draft && screen.composerDraft === undefined ? null : Boolean(screen.draft)
}
