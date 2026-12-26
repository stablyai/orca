import type { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'

/** OMP answers in milliseconds, or about half a second with image compaction on. */
const STUCK_AFTER_MS = 2_000

/** Asks for the agent's context breakdown between turns, through a command the chat never shows.
 *  A prompt sent mid-turn would cancel that turn, so this runs only once the chat is idle. */
export function askAcpContextReport(
  child: AcpStructuredChild,
  lane: AcpStructuredLane,
  now: () => number
): void {
  // After the tick: a message released with the idle signal goes out first, alone in its turn.
  queueMicrotask(() => {
    try {
      ask(child, lane, now)
    } catch {
      // Callers are ending a turn or a Stop; the card keeps its total.
    }
  })
}

function ask(child: AcpStructuredChild, lane: AcpStructuredLane, now: () => number): void {
  const { connection, options, turns } = child
  const command = options.dialect.contextReport
  const { context, providerSessionId } = lane.translator
  const { hidden } = context
  if (
    !command ||
    !connection.sideCommand ||
    hidden.pending ||
    child.closeRequested ||
    connection.closed ||
    connection.exited ||
    options.commandReply !== null ||
    turns?.running !== false ||
    // An agent without the command would send its text to the model.
    !options.readCommands()?.some(({ name }) => name === command.name)
  ) {
    return
  }
  const openTurn = lane.openTurnId
  if (openTurn !== null) {
    // The journal still holds a turn open: the host's command turn, or an end it has yet to admit.
    void lane.whenTurnLeaves(openTurn).then(() => {
      // Still open means the lane closed instead.
      if (lane.openTurnId !== openTurn) {
        askAcpContextReport(child, lane, now)
      }
    })
    return
  }
  const askedAt = now()
  hidden.begin(() => {
    // Only a stuck command: the cancel also stops work the agent started by itself.
    if (now() - askedAt >= STUCK_AFTER_MS) {
      void connection.cancel().catch(() => undefined)
    }
  })
  let answered = false
  // Settled in wire order: the next prompt's output may already be behind the answer.
  const settled = (outcome: unknown): void => {
    answered = true
    const ended =
      typeof outcome === 'object' &&
      outcome !== null &&
      'stopReason' in outcome &&
      outcome.stopReason === 'end_turn'
    const held = hidden.finish()
    const report = held && command.read(held.text)
    if (!report) {
      if (!ended) {
        // A failed or stopped command replied nothing, so held text is other output.
        held?.deliver()
      }
      return
    }
    const capturedAt = now()
    const model = options.concreteModelId() ?? options.currentModel() ?? 'unknown'
    lane.apply(
      context.update(
        {
          used: { kind: 'report', ...report, model, capturedAt },
          window: { tokens: report.windowTokens, capturedAt }
        },
        { thread: providerSessionId }
      )
    )
  }
  // Once answered, the next report may already be pending.
  const unsent = (): void => {
    if (!answered) {
      hidden.abandon()
    }
  }
  try {
    connection.sideCommand(`/${command.name}`, null, settled).catch(unsent)
  } catch (error) {
    unsent()
    throw error
  }
}
