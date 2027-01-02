import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { readWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import {
  structuredWorkerIdentities,
  structuredWorkerIdentityFromRow
} from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'

type BotDeepLinkWorkerRuntime = {
  parts: {
    orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
  }
}

function isLocalHostScope(scope: string | null | undefined): boolean {
  const parsed = readWorkerTerminalHostScope(scope)
  return parsed.kind === 'local' || parsed.kind === 'absent'
}

/** Worktree of the newest local connector-started worker whose chat is `workerSessionId`. */
export async function resolveLocalConnectorWorkerWorktree(
  runtime: BotDeepLinkWorkerRuntime,
  creatorSessionId: string,
  workerSessionId: string
): Promise<string | null> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const structuredHandle =
    structuredWorkerIdentities.getBySessionId(workerSessionId)?.handle ?? null
  const candidates = await orchestrationReader().read(db, 'localConnectorWorkerCandidates', {
    creatorSessionId,
    workerSessionId,
    structuredHandle
  })
  for (const candidate of candidates) {
    if (
      candidate.isFederated ||
      !isLocalHostScope(candidate.dispatchHostScope) ||
      !isLocalHostScope(candidate.ownedResource?.host_scope)
    ) {
      continue
    }
    const rawHandle = candidate.rawAgentTerminalHandle
    const resource =
      rawHandle && candidate.ownedResource?.terminal_handle === rawHandle
        ? candidate.ownedResource
        : candidate.handleResource
    if (!isLocalHostScope(resource?.host_scope)) {
      continue
    }
    const structured =
      rawHandle && isStructuredWorkerHandle(rawHandle)
        ? (structuredWorkerIdentities.get(rawHandle) ??
          (resource ? structuredWorkerIdentityFromRow(resource) : null))
        : null
    if (structured && structured.hostScope.kind === 'ssh') {
      continue
    }
    const chatSessionId =
      structured?.sessionId ?? (candidate.handedOn ? null : parseOrcaSessionAddress(rawHandle))
    if (chatSessionId !== workerSessionId) {
      continue
    }
    const worktreeId = candidate.worktreeId ?? structured?.worktreeId ?? null
    if (worktreeId) {
      return worktreeId
    }
  }
  return null
}
