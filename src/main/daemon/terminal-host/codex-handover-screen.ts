import type { Session } from '../sessions/session'
import { evaluateAgentStateRules } from '../../runtime/agent-state-rules/agent-state-rules-engine'
import {
  detectTerminalWaitBlockedReason,
  isQuietReadyScreenBody
} from '../../runtime/terminal/wait/terminal-wait-detection'
import { readScreenInputVeto } from '../../runtime/terminal/wait/screen-input-veto'
import { detectAgentStatusFromTitle } from '../../../shared/agent-status/title/agent-title-status'
import { restoreProjectedComposerDraft } from '../emulation/terminal-screen-projection'
import { isCodexComposerReadyScreen } from '../../runtime/agent-state-rules/codex-screen-predicates'
import { evaluateTuiIdle } from '../../runtime/terminal/wait/tui-idle-evidence'

export function codexHandoverComposerReady(session: Session, expectedDraft?: '/quit'): boolean {
  const snapshot = session.getVisibleProjection()
  const projection = snapshot?.visibleProjection
  if (
    !snapshot ||
    !projection ||
    !snapshot.modes.bracketedPaste ||
    (expectedDraft ? projection.draft !== expectedDraft : Boolean(projection.draft))
  ) {
    return false
  }
  const painted = restoreProjectedComposerDraft(projection.lines, projection.draft)
  const text = painted.join('\n').toLowerCase()
  if (detectTerminalWaitBlockedReason(text) !== null) {
    return false
  }
  const lines = expectedDraft
    ? painted.map((line) => (line.trim() === '› /quit' ? '› Ask Codex to do anything' : line))
    : painted
  const screen = lines.join('\n').toLowerCase()
  if (!isCodexComposerReadyScreen(screen)) {
    return false
  }
  const status = snapshot.lastTitle ? detectAgentStatusFromTitle(snapshot.lastTitle) : null
  if (status === 'working') {
    return false
  }
  const readScreen = () => ({
    lines: painted,
    alternateScreen: snapshot.modes.alternateScreen
  })
  const veto = readScreenInputVeto('codex', readScreen, readScreen)
  if (veto === true) {
    return false
  }
  if (expectedDraft) {
    return true
  }
  return (
    evaluateTuiIdle({
      record: { lastAgentStatus: status, lastOutputAt: session.lastActivityAt || null },
      agent: 'codex',
      firstPartyStatus: null,
      titleObservedAtEpochMs: null,
      quiescenceMs: 1000,
      readTailBlockedReason: () => detectTerminalWaitBlockedReason(text),
      readPositiveBodyEvidence: () => false,
      readQuietReadyBodyEvidence: () => isQuietReadyScreenBody(text, 'codex', () => lines),
      readAgentRuleVerdict: () =>
        evaluateAgentStateRules('codex', { readScreenLines: () => lines, readText: () => text }),
      readScreenInputVeto: () => veto,
      readProgramSignInWaitScreen: () =>
        detectTerminalWaitBlockedReason(text) === 'agent-sign-in-prompt'
    }).kind === 'ready-strong'
  )
}
