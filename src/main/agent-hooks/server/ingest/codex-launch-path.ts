import { isPerAccountManagedCodexHome } from '#shared/ai-vault/resume/ai-vault-resume-preparation'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { join } from 'node:path'
import { codexRolloutLocation } from '../../../codex/history/resume/codex-rollout-path-in-home'

/** Codex names a resumed rollout by its real path; the launch already saved it under the account. */
export function keepCodexLaunchPath<T extends AgentHookEventPayload>(
  previous: AgentHookEventPayload | undefined,
  event: T
): T {
  const session = event.providerSession
  const saved = previous?.providerSession
  if (
    event.payload.agentType !== 'codex' ||
    event.connectionId !== null ||
    previous?.connectionId !== null ||
    !session?.transcriptPath ||
    !saved?.transcriptPath ||
    saved.id !== session.id ||
    saved.transcriptPath === session.transcriptPath ||
    previous.payload.agentType !== 'codex' ||
    previous.agentPresence?.ended
  ) {
    return event
  }
  const home = codexRolloutLocation(saved.transcriptPath)?.home
  const reported = codexRolloutLocation(session.transcriptPath)
  return home &&
    reported &&
    isPerAccountManagedCodexHome(home) &&
    !isPerAccountManagedCodexHome(reported.home)
    ? { ...event, providerSession: { ...session, transcriptPath: join(home, reported.tail) } }
    : event
}
