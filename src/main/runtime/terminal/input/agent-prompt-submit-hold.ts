import {
  projectedComposerDraft,
  restoreProjectedComposerDraft
} from '../../../daemon/emulation/terminal-screen-projection'
import { isHeldAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import type { RuntimeTerminalWaitBlockedReason } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import { detectTerminalWaitBlockedReason } from '../wait/terminal-wait-detection'

/** A dialog on a screen, read with the composer's draft put back, unless that draft is exactly the
 *  brief: its own text may read like a dialog. Any other draft may be a dialog's selected row. */
export function readSubmitHoldOnScreen(
  screen: Pick<RuntimeVisibleTerminalState, 'lines' | 'draft' | 'composerDraft'>,
  briefDrafts: readonly string[]
): RuntimeTerminalWaitBlockedReason | null {
  const composerDraft = projectedComposerDraft(screen)
  const holdsBrief = briefDrafts.some((brief) => isHeldAgentPromptDraft(composerDraft, brief, 0))
  const lines = holdsBrief
    ? screen.lines
    : restoreProjectedComposerDraft(screen.lines, composerDraft)
  return detectTerminalWaitBlockedReason(lines.join('\n'))
}
