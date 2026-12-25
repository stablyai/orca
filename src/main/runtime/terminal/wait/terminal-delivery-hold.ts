import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { agentComposerHoldsUnsentText } from '../input/agent-composer-unsent-text'
import type { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import type { AntigravityDeliveryScreenHold } from './antigravity-mail-screen-guard'
import { USER_INPUT_HOLD_CAP_MS } from './claude-open-dialog-hold'

// Hold briefly after a live keystroke so notices never flush mid-word before the echo renders.
const ACTIVE_TYPING_HOLD_MS = 1500

export type PtyDeliveryHold = AntigravityDeliveryScreenHold | 'draft' | 'open-subagent' | 'stopping'
export type PtyInputHold = Exclude<PtyDeliveryHold, 'draft'>

export function isPtyActivelyTyping(facts: TerminalRunFactsRegister, ptyId: string): boolean {
  const lastTypedAt = facts.readLastTypedInputAt(ptyId)
  return lastTypedAt !== null && Date.now() - lastTypedAt < ACTIVE_TYPING_HOLD_MS
}

/** An unsent draft would be submitted with the injected text; the cap bounds an abandoned or misread one.
 *  Typed text only: an agent's dim prompt suggestion is not the user's draft (#38015). */
export function evaluatePtyDeliveryHold(args: {
  ptyId: string
  awaitingUserInput?: boolean
  screenHold?: PtyInputHold
  facts: TerminalRunFactsRegister
  state: RuntimeHeadlessTerminal | null
  hydrationPending: boolean
  agent: TerminalAgent | null
  providerHasDraft?: boolean
}): PtyDeliveryHold {
  if (args.awaitingUserInput) {
    return 'prompt'
  }
  if (args.screenHold) {
    return args.screenHold
  }
  const { ptyId, facts, state } = args
  if (isPtyActivelyTyping(facts, ptyId)) {
    return 'draft'
  }
  const draft =
    (!!state && agentComposerHoldsUnsentText(state.emulator.getCursorLineContext(), args.agent)) ||
    args.providerHasDraft === true
  const typedAt = facts.readLastDrivingInputAt(ptyId)
  const heldNoticeAt = facts.readHeldMailNoticeAt(ptyId)
  // A held mailbox notice is a draft Orca typed: no later notice is typed over it.
  const drivingInputAt =
    typedAt === null || heldNoticeAt === null
      ? (typedAt ?? heldNoticeAt)
      : Math.max(typedAt, heldNoticeAt)
  const unattributed = drivingInputAt === null && facts.readProcessStartedAt(ptyId) === null
  // Why: main saw every input to a process it started, so with no typing there the draft is Orca's
  // launch text; a process it attached to, as after a restart, may hold one typed before, which a
  // screen still restoring cannot rule out yet.
  const restoring = !state && args.hydrationPending
  const unattributedSince = facts.noteUnattributedDraft(ptyId, unattributed && (draft || restoring))
  const holdSince = drivingInputAt ?? unattributedSince
  const holding =
    (draft || (unattributed && restoring)) &&
    holdSince !== null &&
    Date.now() - holdSince <= USER_INPUT_HOLD_CAP_MS
  return holding ? (draft ? 'draft' : 'restoring') : null
}
