import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  listCodexThreadBackgroundTerminals,
  terminateCodexBackgroundTerminals
} from './codex-background-terminals'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'

// The note is a courtesy: a Codex that does not answer must not hold up the stop.
const NOTE_TIMEOUT_MS = 2_000

/** The adapter's `stopCommand`. Codex calls the command failed, so a note says the user ended it. */
export async function stopCodexCommand(
  sessions: ReadonlyMap<string, CodexSession>,
  input: Parameters<NonNullable<StructuredAgentSessionAdapter['stopCommand']>>[0],
  timeoutMs: number | undefined
): Promise<{ cancelled: boolean }> {
  const session = sessions.get(input.sessionId)
  const isCurrent = () =>
    session !== undefined &&
    sessions.get(input.sessionId) === session &&
    !session.ended &&
    session.fence === input.fence
  const command = isCurrent() ? session?.backgroundTasks.liveCall(input.callId) : undefined
  // A reused item ID keeps the earlier command, which is not the one the person chose.
  if (!session || !command || command.idReused) {
    return { cancelled: false }
  }
  const { threadId } = command
  if (command.processId === undefined) {
    // An approved command starts without its process, which only Codex's list names.
    const listed = await listCodexThreadBackgroundTerminals(session.connection, threadId, timeoutMs)
    session.backgroundTasks.adoptListed(listed ?? [])
  }
  const { processId } = command
  if (processId === undefined || !session.backgroundTasks.stopsTerminals || !isCurrent()) {
    return { cancelled: false }
  }
  if (!command.stopNoted) {
    command.stopNoted = true
    const text = `The user pressed Stop on the running command \`${command.task.description ?? ''}\`. If that ended it early, do not start it again unless the user asks.`
    const content = [{ type: 'input_text', text }]
    // First, so the model's next step reads it. A Codex without the method still stops the command.
    await session.connection
      .request(
        'thread/inject_items',
        { threadId, items: [{ type: 'message', role: 'developer', content }] },
        { timeoutMs: NOTE_TIMEOUT_MS }
      )
      .catch(() => undefined)
  }
  const { stopped } = await terminateCodexBackgroundTerminals(
    session.connection,
    [{ threadId, processId }],
    {
      timeoutMs,
      isCurrent
    }
  )
  return { cancelled: stopped > 0 }
}
