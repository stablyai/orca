import type { BackendCoreIpcInvokeChannel } from '#shared/backend/backend-runtime-contract'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

const repeatableReads = new Set<BackendCoreIpcInvokeChannel>([
  'ephemeralVm:listRecipes',
  'ephemeralVm:listRecipeCatalog',
  'ephemeralVm:listRuntimes',
  'ephemeralVm:listPendingCheckouts',
  'ephemeralVm:listCredentialEnvNames',
  'app:holdsStructuredAgentSessions',
  'app:getFloatingTerminalCwd',
  'app:getFloatingMarkdownDirectory',
  'settings:get',
  'ui:get',
  'onboarding:get',
  'gh:checkOrcaStarred',
  'gh:getProjectViewTable',
  'gh:listWorkItems',
  'gh:prCheckDetails',
  'gh:prChecks',
  'gh:prComments',
  'gh:prFileContents',
  'gh:projectWorkItemDetailsBySlug',
  'gh:workItemDetails',
  'gitlab:listWorkItems',
  'repos:list',
  'repos:listWslMoved',
  'repos:listHostCatalogSnapshots',
  'projects:list',
  'projectHostSetups:list',
  'projectGroups:list',
  'folderWorkspaces:list',
  'session:list-host-ids',
  'session:list-pure-client-frozen',
  'worktrees:listKnownLocal',
  'worktrees:listKnownForExecutionHost'
])

export function isRepeatableRead(channel: BackendCoreIpcInvokeChannel, args: unknown[]): boolean {
  if (channel === 'session:get') {
    return args[1] === undefined
  }
  if (channel === 'worktrees:listDetected') {
    const request = args[0]
    return (
      typeof request === 'object' &&
      request !== null &&
      'executionHostId' in request &&
      request.executionHostId === LOCAL_EXECUTION_HOST_ID
    )
  }
  return repeatableReads.has(channel)
}
