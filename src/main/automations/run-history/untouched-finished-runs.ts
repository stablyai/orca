import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

async function readSinglePromptChats(sessionIds: readonly string[]): Promise<readonly string[]> {
  const readers = getStructuredAgentSessionHost()?.deps.journalDatabase.readers
  const result = await readers?.database({ kind: 'single-prompt-chats', sessionIds })
  return result?.kind === 'single-prompt-chats' ? result.chats : []
}

/** The panes and chats of scheduled runs that completed since this host started and that nobody wrote
 *  in, as far as the host is certain. A reused session holds many runs, so it is never one. */
export async function untouchedFinishedRuns(
  runtime: Pick<OrcaRuntimeService, 'listAutomations' | 'listAutomationRuns' | 'terminalRunFacts'>,
  hostStartedAt = performance.timeOrigin,
  singlePromptChats = readSinglePromptChats
): Promise<string[]> {
  const fresh = new Set(
    runtime
      .listAutomations()
      .flatMap(({ id, bot, reuseSession }) => (bot || reuseSession ? [] : [id]))
  )
  const runs = runtime
    .listAutomationRuns()
    .filter(
      (run) =>
        run.status === 'completed' &&
        run.trigger === 'scheduled' &&
        run.createdAt >= hostStartedAt &&
        fresh.has(run.automationId)
    )
  const panes = runs.flatMap(({ terminalPaneKey, terminalPtyId }) =>
    terminalPaneKey &&
    terminalPtyId &&
    runtime.terminalRunFacts.read(terminalPtyId, undefined).freshSpawn &&
    runtime.terminalRunFacts.readLastTypedInputAt(terminalPtyId) === null
      ? [terminalPaneKey]
      : []
  )
  const chats = runs.flatMap(({ chatSessionId }) => chatSessionId ?? [])
  return [...panes, ...(chats.length > 0 ? await singlePromptChats(chats) : [])]
}
