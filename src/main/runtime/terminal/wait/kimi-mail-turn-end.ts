import { readKimiComposerDraft } from '../../../../shared/terminal/input/kimi-composer'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { isShellInFront } from '../input/terminal-command-paint-record'
import type { TuiIdleEvidenceSource } from './tui-idle-evidence-source'

/** Kimi before 2.9 wraps its messages in OSC 133;A, which ends its OSC 7501 status, so only its hook
 *  still says the turn ended. That report outlives Kimi, so mail reads the foreground before typing. */
export function hasKimiEndedTurn(
  pty: RuntimePtyWorktreeRecord,
  source: Pick<TuiIdleEvidenceSource, 'getHookTurn'>
): boolean {
  const turn = source.getHookTurn?.(pty.ptyId, 'kimi')
  return turn?.state === 'done' && !isShellInFront(pty) && turn.readBlockedReason() === null
}

/** Ended its turn with its composer in front and empty; one that is covered or can't be read holds mail. */
export function isKimiAtEmptyComposer(
  pty: RuntimePtyWorktreeRecord,
  source: Pick<TuiIdleEvidenceSource, 'getHookTurn' | 'readCursorLineContext'>
): boolean {
  return (
    hasKimiEndedTurn(pty, source) &&
    readKimiComposerDraft(source.readCursorLineContext?.(pty.ptyId)) === ''
  )
}
