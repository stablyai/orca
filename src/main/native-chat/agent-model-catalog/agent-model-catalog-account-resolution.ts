import { independentAgentModelCatalog } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { AgentModelCatalogServiceDeps } from './agent-model-catalog-service-contract'
import type { AgentModelCatalogLaunch } from './agent-model-catalog-refresh'
import { recordCatalogKey } from './agent-model-catalog-fingerprint'
import { newChatCatalogKey } from './agent-model-catalog-prewarm'
import { catalogFolder, sessionWorkspacePath } from './agent-model-catalog-workspace'

export async function resolveAgentModelCatalogAccount(
  deps: AgentModelCatalogServiceDeps,
  launch: AgentModelCatalogLaunch,
  current: () => boolean
) {
  const { agent, records } = launch
  const { record, scoped } = records
  const workspacePath =
    launch.inSessionWorkspace ||
    (record &&
      launch.workspacePath === undefined &&
      !launch.legacy &&
      (independentAgentModelCatalog(agent) || deps.agentReadsProjectModelConfig?.(agent) === true))
      ? record
        ? await sessionWorkspacePath(deps, record)
        : null
      : launch.workspacePath
  if (!current()) {
    return null
  }
  const folder = await catalogFolder(deps, agent, workspacePath, scoped)
  if (!current()) {
    return null
  }
  const workspaceId =
    launch.workspaceId ?? scoped?.location.workspaceId ?? record?.location.workspaceId
  const executionHostId =
    launch.executionHostId ?? scoped?.location.executionHostId ?? record?.location.executionHostId
  const project = await deps
    .resolveProjectEnvironment?.({
      ...(workspacePath !== undefined ? { workspacePath } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(launch.projectId ? { projectId: launch.projectId } : {}),
      ...(executionHostId ? { executionHostId } : {})
    })
    .catch(() => null)
  if (!current()) {
    return null
  }
  const projectId = project?.projectId ?? launch.projectId
  const account = scoped
    ? recordCatalogKey(scoped, folder, projectId)
    : await newChatCatalogKey(deps, agent, folder, {
        ...(projectId ? { projectId } : {}),
        ...(executionHostId ? { executionHostId } : {})
      })
  if (!current() || !account) {
    return null
  }
  const projectEnv = project?.env ?? {}
  return {
    record,
    scoped,
    workspacePath,
    folder,
    base: account.fingerprint,
    probeHome: account.accountHome,
    projectContext: {
      ...(projectId ? { projectId } : {}),
      ...(executionHostId ? { executionHostId } : {}),
      ...(Object.keys(projectEnv).length > 0 ? { projectEnv } : {})
    }
  }
}
