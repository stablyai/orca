import {
  projectedComposerDraft,
  restoreProjectedComposerDraft
} from '../../../daemon/emulation/terminal-screen-projection'
import { isHeldAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import type { RuntimeTerminalPromptSubmitHold } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import { detectTerminalWaitBlockedReason } from '../wait/terminal-wait-detection'

type SubmitHoldScreen = Pick<RuntimeVisibleTerminalState, 'lines' | 'draft' | 'composerDraft'>

/** The pasted text and any `leadLine` typed ahead of it; a Windows brief pointer has none. */
export type PastedAgentPrompt = {
  prompt: string | undefined
  leadLine: string | undefined
  workerBrief: true | undefined
}

function isPastedPromptDraft(
  draft: string | undefined,
  { prompt, leadLine }: PastedAgentPrompt
): boolean {
  if (!draft || prompt === undefined) {
    return false
  }
  if (isHeldAgentPromptDraft(draft, prompt, 0)) {
    return true
  }
  if (!leadLine) {
    return false
  }
  // Claude wraps the lead line and may collapse the paste after it into a chip.
  const unwrapped = draft.replace(/\s+/g, ' ')
  return (
    isHeldAgentPromptDraft(draft, `${leadLine} ${prompt}`, 0) ||
    (unwrapped.startsWith(`${leadLine} `) &&
      isHeldAgentPromptDraft(unwrapped.slice(leadLine.length), prompt, 0))
  )
}

/** What Enter would answer instead of submitting the paste: a dialog on the screen, or a permission
 *  signal. A settled signal holds until a caught-up screen shows exactly the worker brief in the
 *  composer, since an idle title can cover a menu that is still open (#79369). */
export function readPastedPromptSubmitHold(
  screen: SubmitHoldScreen | null,
  pasted: PastedAgentPrompt,
  permission: 'none' | 'settled' | 'live',
  screenCaughtUp: boolean
): RuntimeTerminalPromptSubmitHold | null {
  const draft = screen ? projectedComposerDraft(screen) : undefined
  const holdsPrompt = isPastedPromptDraft(draft, pasted)
  if (screen) {
    // Any other draft goes back: it may be a dialog's selected row, while the prompt's own text may
    // read like a dialog.
    const lines = holdsPrompt ? screen.lines : restoreProjectedComposerDraft(screen.lines, draft)
    const dialog = detectTerminalWaitBlockedReason(lines.join('\n'))
    if (dialog) {
      return dialog
    }
  }
  const briefShown = pasted.workerBrief && holdsPrompt && screenCaughtUp
  return permission === 'none' || (permission === 'settled' && briefShown)
    ? null
    : 'agent-approval-prompt'
}
