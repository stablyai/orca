import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRewindCheckpointAvailability } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { RewindCheckpointService } from './rewind-checkpoint-service'
import type { RewindCheckpointWorkspaceBusyCheck } from './rewind-checkpoint-budget'
import type {
  createStructuredAgentSessionRewindCheckpoints,
  StructuredAgentSessionRewindCheckpoints
} from './rewind-checkpoint-host'

export function createNativeRewindFiles(
  readHost: Parameters<typeof createStructuredAgentSessionRewindCheckpoints>[0],
  resolveSessionDirectory: (
    id: string,
    signal?: AbortSignal
  ) => Promise<{ cwd: string; wslDistro: string | null } | null>,
  isWorkspaceBusy: RewindCheckpointWorkspaceBusyCheck,
  getService: () => RewindCheckpointService
) {
  const nativeAvailability = async (
    sessionId: string,
    itemId: string,
    signal?: AbortSignal
  ): Promise<AgentSessionRewindCheckpointAvailability | null> => {
    const { deps, sessions } = readHost()
    const record = deps.store.getRecord(sessionId)
    const check =
      record && deps.agents.registration(record.provider)?.adapter.checkNativeRewindFiles
    if (!check) {
      return null
    }
    const journal = sessions.get(sessionId)?.journal
    const head = record && agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
    const directory = await resolveSessionDirectory(sessionId, signal)
    if (!journal || !head || !directory || signal?.aborted) {
      return { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    }
    if (await isWorkspaceBusy(directory.cwd, directory.wslDistro, sessionId, signal)) {
      return { canRestoreFiles: false, reason: 'workspace-busy' }
    }
    const cut = await journal.reads.rewindCut({
      itemId,
      provider: record.provider,
      nativeId: head.nativeId
    })
    const available =
      cut &&
      'beforeTurnId' in cut &&
      (await check({ sessionId, beforeTurnId: cut.beforeTurnId, signal }).catch(() => false))
    return available && !signal?.aborted
      ? { canRestoreFiles: true }
      : { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
  }

  const run: NonNullable<StructuredAgentSessionRewindCheckpoints['runNativeRestore']> = async (
    sessionId,
    task
  ) => {
    const directory = await resolveSessionDirectory(sessionId)
    if (!directory) {
      return { ok: false, reason: 'checkpoint-unavailable' }
    }
    const workspaceId = readHost().deps.store.getRecord(sessionId)?.location.workspaceId
    return getService().runNativeRestore(
      directory.cwd,
      directory.wslDistro,
      async () => {
        if (await isWorkspaceBusy(directory.cwd, directory.wslDistro, sessionId)) {
          return { ok: false, reason: 'workspace-busy' }
        }
        return task()
      },
      { sessionId, workspaceId }
    )
  }
  return { availability: nativeAvailability, run }
}
