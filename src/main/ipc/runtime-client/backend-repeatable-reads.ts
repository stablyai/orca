import type { BackendCoreIpcInvokeChannel } from '#shared/backend/backend-runtime-contract'
import {
  FILESYSTEM_GIT_COMMIT_CHANNELS,
  FILESYSTEM_GIT_INDEX_CHANNELS
} from '#shared/backend/backend-filesystem-ipc-channels'
import { UNINTERRUPTED_WRITE_CHANNELS } from '#shared/backend/backend-runtime-ipc-channels'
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

/**
 * What a person does waits out an outage. Anything not named here behaves as if nothing could wait,
 * so never add what windows repeat by themselves: on return, on focus or on a timer.
 */
const personsActs = new Set<string>([
  ...UNINTERRUPTED_WRITE_CHANNELS,
  ...FILESYSTEM_GIT_INDEX_CHANNELS,
  ...FILESYSTEM_GIT_COMMIT_CHANNELS,
  'settings:set',
  'preflight:detectAgents',
  'terminal.create',
  'terminal.split',
  'layout.apply',
  // Shows what the acts above changed; a window opens one at a time.
  'layout.subscribe',
  'agentSession.createSupport',
  'agentSession.create',
  'agentSession.cancel'
])

export function isPersonsAct(name: string, args?: unknown[]): boolean {
  const request = args?.[0]
  return (
    personsActs.has(name) ||
    // The check before closing a terminal; agent start-up polls the same channel without this flag.
    (name === 'pty:inspectProcess' &&
      typeof request === 'object' &&
      request !== null &&
      'scanChildProcesses' in request &&
      request.scanChildProcesses === true)
  )
}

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
