import { coordinatorKeepOpenByDefault } from '../../../rpc/methods/orchestration/worker/start/worker-keep-open-default'
import { botOfSession } from '../../../../bots/chats/bot-session-tabs'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationPartyIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'

export function remoteOwnedKeepOpen(
  runtime: OrcaRuntimeService,
  worktree: string | undefined,
  coordinator: OrchestrationPartyIdentity | null,
  creatorDispatchId?: string
) {
  return coordinatorKeepOpenByDefault(
    runtime.parts.orchestration.getOrchestrationDb(),
    worktree,
    {
      orcaSessionId: coordinator?.orcaSessionId ?? null,
      creatorDispatchId: creatorDispatchId ?? null
    },
    (sessionId) => botOfSession(runtime.bots, sessionId) !== null
  )
}
