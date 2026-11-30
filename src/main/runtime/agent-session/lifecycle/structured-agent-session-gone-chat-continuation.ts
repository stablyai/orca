// A kept chat whose agent ended before its reattach (or an ended agent that first replays its
// output) is cut after the launch's cold batch ran; continue it as that batch would have.

import type { StructuredAgentSessionLaunchContinuationDeps } from './structured-agent-session-launch-continuation'

/** The chats this continued on its own; none while the setting is off. */
export async function continueGoneChats(
  deps: StructuredAgentSessionLaunchContinuationDeps,
  sessionIds: string[],
  owner: string
): Promise<string[]> {
  if (!deps.resumeWorkOnRestart()) {
    return []
  }
  const recordedBy = Date.now()
  try {
    const answer = await deps.restartResume.continueAfterRestart(sessionIds, owner, undefined, {
      automatic: true,
      recordedSince: deps.startedAt
    })
    return answer.continued.flatMap((outcome) =>
      outcome.outcome === 'continued' ? [outcome.sessionId] : []
    )
  } finally {
    await deps.restartResume.passOverAutomatic(recordedBy).catch((error: unknown) => {
      console.warn('[agent-session] passing over restart offers failed', error)
    })
  }
}
