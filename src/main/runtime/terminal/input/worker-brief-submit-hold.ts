import { detectTerminalWaitBlockedReason } from '../wait/terminal-wait-detection'
import {
  projectedComposerDraft,
  restoreProjectedComposerDraft
} from '../../../daemon/emulation/terminal-screen-projection'
import { isHeldAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import type { RuntimeTerminalPromptSubmitHold } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'

type WorkerBriefScreen = Pick<RuntimeVisibleTerminalState, 'lines' | 'draft' | 'composerDraft'>

/** A pasted worker brief and the lead line typed ahead of it. */
export type WorkerBrief = { prompt: string | undefined; leadLine: string | undefined }

function isBriefDraft(draft: string | undefined, { prompt, leadLine }: WorkerBrief): boolean {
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

/** What Enter would answer instead of submitting the pasted brief: a dialog on the screen, or a
 *  permission signal. A settled signal holds until a caught-up screen shows exactly the brief in
 *  the composer, since an idle title can cover a menu that is still open (#79369). */
export function readWorkerBriefSubmitHold(
  screen: WorkerBriefScreen | null,
  brief: WorkerBrief,
  permission: 'none' | 'settled' | 'live',
  screenCaughtUp: boolean
): RuntimeTerminalPromptSubmitHold | null {
  const draft = screen ? projectedComposerDraft(screen) : undefined
  const holdsBrief = isBriefDraft(draft, brief)
  if (screen) {
    // Why put another draft back: it may be a dialog's selected row, while the brief's own text may
    // read like a dialog.
    const lines = holdsBrief ? screen.lines : restoreProjectedComposerDraft(screen.lines, draft)
    const dialog = detectTerminalWaitBlockedReason(lines.join('\n'))
    if (dialog) {
      return dialog
    }
  }
  return permission === 'none' || (permission === 'settled' && screenCaughtUp && holdsBrief)
    ? null
    : 'agent-approval-prompt'
}
