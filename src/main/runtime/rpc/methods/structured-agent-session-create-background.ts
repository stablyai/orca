import type { createStructuredAgentSessionForWorktree } from './structured-sessions/creation/structured-agent-session-create'
import { createStructuredAgentSessionForWorktreeLazily } from './structured-sessions/creation/structured-agent-session-create-lazy'

/** Background work: a chat with no tab, which opening it later (`agentSession.reveal`) adds. */
export async function createBackgroundStructuredAgentSession(
  args: Omit<Parameters<typeof createStructuredAgentSessionForWorktree>[0], 'person'>
): ReturnType<typeof createStructuredAgentSessionForWorktree> {
  const created = await createStructuredAgentSessionForWorktreeLazily({ ...args, person: 'no-one' })
  // Founding records every new chat as having a tab; this one has none for a restart to restore, yet
  // stays open, so orchestration mail still reaches it.
  if (created.ok) {
    await (
      await args.ensureHost()
    ).tabs.setSessionTabVisibility(args.envelope.sessionId, false, undefined, {
      background: true
    })
  }
  return created
}
