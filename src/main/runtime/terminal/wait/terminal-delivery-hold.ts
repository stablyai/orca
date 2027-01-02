import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { readCursorAgentTypedDraft } from '#shared/terminal/input/cursor-agent-composer-draft'
import { isTerminalComposerInShellMode } from '#shared/terminal/input/terminal-composer-draft'
import {
  agentComposerHoldsTextAtCursor,
  agentComposerHoldsUnsentText,
  composerDraftCursor
} from '../input/agent-composer-unsent-text'
import { readRecognizedAgentComposerDraftFromContext } from '../input/agent-composer-draft-reader'
import type { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import type { AntigravityDeliveryScreenHold } from './antigravity-mail-screen-guard'
import { USER_INPUT_HOLD_CAP_MS } from './claude-open-dialog-hold'

// Hold briefly after a live keystroke so notices never flush mid-word before the echo renders.
const ACTIVE_TYPING_HOLD_MS = 1500

export type PtyDeliveryHold =
  | AntigravityDeliveryScreenHold
  | 'draft'
  | 'open-subagent'
  | 'overlay'
  | 'stopping'
export type PtyInputHold = Exclude<PtyDeliveryHold, 'draft'>

/** False once Orca wrote after the person: a draft showing then may be Orca's. */
function wasLastTextTypedByUser(facts: TerminalRunFactsRegister, ptyId: string): boolean {
  const typedAt = facts.readLastTypedInputAt(ptyId)
  return typedAt !== null && typedAt === facts.readLastTextInputAt(ptyId)
}

export function isPtyActivelyTyping(
  facts: TerminalRunFactsRegister,
  ptyId: string,
  outputAt: number | null
): boolean {
  const lastTypedAt = facts.readLastTypedInputAt(ptyId)
  return (
    (lastTypedAt !== null && Date.now() - lastTypedAt < ACTIVE_TYPING_HOLD_MS) ||
    isTypingUndrawn(facts, ptyId, outputAt)
  )
}

function isTypingUndrawn(
  facts: TerminalRunFactsRegister,
  ptyId: string,
  outputAt: number | null
): boolean {
  return facts.isPersonTyping(ptyId) && (outputAt ?? 0) < (facts.readLastTypedInputAt(ptyId) ?? 0)
}

/** When a person's last key came, if it had time to be drawn and was not; else null. */
export function readOverdueKeyAt(
  facts: TerminalRunFactsRegister,
  ptyId: string,
  outputAt: number | null
): number | null {
  const typedAt = facts.readLastTypedInputAt(ptyId)
  return typedAt !== null &&
    Date.now() - typedAt >= ACTIVE_TYPING_HOLD_MS &&
    isTypingUndrawn(facts, ptyId, outputAt)
    ? typedAt
    : null
}

/** An unsent draft would be submitted with the injected text. One the person typed holds while it
 *  shows; the cap bounds one that may be misread or Orca's own.
 *  Typed text only: an agent's dim prompt suggestion is not the user's draft (#38015). */
export function evaluatePtyDeliveryHold(args: {
  ptyId: string
  awaitingUserInput?: boolean
  screenHold?: PtyInputHold
  facts: TerminalRunFactsRegister
  outputAt: number | null
  providerReadsComposer: () => boolean
  state: RuntimeHeadlessTerminal | null
  hydrationPending: boolean
  agent: TerminalAgent | null
  providerHasDraft?: boolean
  /** Rules out a suggestion, which `providerHasDraft` can't. */
  providerHoldsTypedText?: () => boolean
  showsOwnMailNotice?: () => boolean
  /** Whether Pi's input box holds text, as Orca's Pi extension last reported it. */
  reportedDraft?: boolean
}): PtyDeliveryHold {
  if (args.awaitingUserInput) {
    return 'prompt'
  }
  if (args.screenHold) {
    return args.screenHold
  }
  const { ptyId, facts, state } = args
  if (isPtyActivelyTyping(facts, ptyId, args.outputAt)) {
    return 'draft'
  }
  const cursor = composerDraftCursor(
    state?.emulator.getCursorLineContext() ?? null,
    args.reportedDraft
  )
  const draft =
    agentComposerHoldsUnsentText(cursor, args.agent) ||
    args.providerHasDraft === true ||
    args.reportedDraft === true ||
    // Only here, so the cap bounds a misread of Cursor's box.
    (args.agent === 'cursor' &&
      facts.readLastTypedInputAt(ptyId) !== null &&
      Boolean(readCursorAgentTypedDraft(cursor)))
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
  // Why no cap: a shell would run the notice, and its `check` reads the mail without the agent.
  if (isTerminalComposerInShellMode(cursor)) {
    return 'draft'
  }
  if (
    draft &&
    wasLastTextTypedByUser(facts, ptyId) &&
    (state
      ? agentComposerHoldsTextAtCursor(cursor, args.agent)
      : args.providerHoldsTypedText?.() === true) &&
    !args.showsOwnMailNotice?.()
  ) {
    return 'draft'
  }
  const readsComposer = (): boolean =>
    args.reportedDraft === false ||
    (args.agent === 'cursor'
      ? readCursorAgentTypedDraft(cursor) === ''
      : state
        ? readRecognizedAgentComposerDraftFromContext(
            cursor,
            args.agent,
            args.agent === 'antigravity'
          ) !== null
        : args.providerReadsComposer())
  if (facts.isPersonTyping(ptyId) && !readsComposer()) {
    return 'draft'
  }
  const holdSince = drivingInputAt ?? unattributedSince
  const holding =
    (draft || (unattributed && restoring)) &&
    holdSince !== null &&
    Date.now() - holdSince <= USER_INPUT_HOLD_CAP_MS
  return holding ? (draft ? 'draft' : 'restoring') : null
}
