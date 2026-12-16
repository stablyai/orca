import type { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'

/** Asks for the agent's context breakdown between turns, through a command the chat never shows.
 *  A prompt sent mid-turn would cancel that turn, so this runs only once the chat is idle. */
export function askAcpContextReport(
  child: AcpStructuredChild,
  lane: AcpStructuredLane,
  now: () => number
): void {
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
    void lane.whenTurnLeaves(openTurn).then(() => askAcpContextReport(child, lane, now))
    return
  }
  hidden.begin()
  let answered = false
  // Settled in wire order: the next prompt's output may already be behind the answer.
  const settled = (outcome: unknown): void => {
    answered = true
    if (outcome instanceof Error) {
      hidden.abandon()
      return
    }
    const reply = hidden.finish()
    const report = reply === null ? null : command.read(reply)
    if (!report) {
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
  } catch {
    // Callers are ending a turn or a Stop; a failed ask must not reach them.
    unsent()
  }
}
