import { loadOrchestrationDbClass } from '../../runtime/orchestration/db/orchestration-db-class'
import { loadBotSubsystems } from '../../runtime/construction/bot-subsystems-slot'

/** Everything the teammate rig loads lazily; the chat host is the slowest part. */
export async function loadTeammateRigModules(): Promise<void> {
  await Promise.all([
    loadBotSubsystems(),
    loadOrchestrationDbClass(),
    import('../../runtime/agent-session/installation/structured-agent-session-host-assembly')
  ])
}
