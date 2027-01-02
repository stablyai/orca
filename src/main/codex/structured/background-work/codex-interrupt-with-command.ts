import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { interruptCodexStructuredTurn } from '../prompts/codex-structured-prompt-ownership'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'
import {
  listCodexThreadBackgroundTerminals,
  terminateCodexBackgroundTerminals
} from './codex-background-terminals'

/** The adapter's `interruptTurn`. Codex leaves a turn's command running; with `endsCommand` the one
 *  that turn still waits on ends too, never a server it moved on from or a subagent's command. */
export async function interruptCodexTurnAndCommand(
  sessions: Map<string, CodexSession>,
  request: Parameters<NonNullable<StructuredAgentSessionAdapter['interruptTurn']>>[0],
  {
    logger,
    requestTimeoutMs
  }: Pick<CodexStructuredSessionAdapterDeps, 'logger' | 'requestTimeoutMs'>
): ReturnType<NonNullable<StructuredAgentSessionAdapter['interruptTurn']>> {
  const { sessionId, fence, turnId, endsCommand } = request
  const session = sessions.get(sessionId)
  const ownTurnId = session?.translator ? session.translator.commandProviderTurnId(turnId) : turnId
  // Read first: once the turn is over its queue may start the next one.
  const command =
    endsCommand && ownTurnId ? session?.backgroundTasks.awaitedCommand(ownTurnId) : undefined
  const outcome = await interruptCodexStructuredTurn(request, sessions, requestTimeoutMs)
  const isCurrent = () =>
    session !== undefined &&
    sessions.get(sessionId) === session &&
    !session.ended &&
    session.fence === fence
  if (session && command && outcome.cancelled) {
    // The turn is over either way; a command that survives shows among the background work.
    await endCommand(session, command, { timeoutMs: requestTimeoutMs, isCurrent }).catch(
      (error: unknown) =>
        logger?.warn('ending an interrupted Codex command failed', {
          scope: 'codex-background-terminals',
          sessionId,
          error
        })
    )
  }
  return outcome
}

async function endCommand(
  { connection }: Pick<CodexSession, 'connection'>,
  { threadId, itemId, processId: known }: { threadId: string; itemId: string; processId?: string },
  options: Parameters<typeof terminateCodexBackgroundTerminals>[2]
): Promise<void> {
  // An approved command starts without its process, which only Codex's list names.
  const processId =
    known ??
    (await listCodexThreadBackgroundTerminals(connection, threadId, options.timeoutMs))?.find(
      (terminal) => terminal.itemId === itemId
    )?.processId
  if (processId !== undefined) {
    await terminateCodexBackgroundTerminals(connection, [{ threadId, processId }], options)
  }
}
