import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'
import { AGENT_SESSION_MODEL_CATALOG_REFRESH_OLD_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { relistsOldModelsOnPickerOpen } from '../../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { structuredAgentSessionHostSupports } from '../host-capabilities/structured-agent-session-host-support'
import { callStructuredAgentSession } from '../requests/structured-agent-session-call'

/** For a picker the user just opened, beside its own read: asks the host to list an old catalog
 *  again. Answers once that settled, with when the host's list was made; undefined if it can't. */
export async function refreshOldModelCatalog(
  target: RuntimeClientTarget,
  scope: { agent: string; sessionId?: string; worktree?: string }
): Promise<number | undefined> {
  if (
    !relistsOldModelsOnPickerOpen(scope.agent) ||
    !(await structuredAgentSessionHostSupports(
      target,
      AGENT_SESSION_MODEL_CATALOG_REFRESH_OLD_RUNTIME_CAPABILITY
    ))
  ) {
    return undefined
  }
  const catalog = await callStructuredAgentSession<AgentSessionModelCatalogResult>(
    target,
    'agentSession.modelCatalog',
    { ...scope, waitForListing: true, refreshOld: true }
  ).catch(() => undefined)
  return catalog && catalog.origin !== 'unknown' ? catalog.fetchedAt : undefined
}
