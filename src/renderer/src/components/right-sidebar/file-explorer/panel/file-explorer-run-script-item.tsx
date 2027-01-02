import { SquareTerminal } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import { createNewTerminalTab } from '@/lib/workspace/tabs/terminal-tab-create'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { resolveHostPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { useAppStore } from '@/store/index'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { SESSION_TABS_CREATE_TERMINAL_SHELL_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import {
  getFileExplorerOperationExecutionHostId,
  getFileExplorerOperationOwnerFromState
} from '@/lib/files/explorer/file-explorer-operation-owner'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { buildFileExplorerScriptLaunch } from './file-explorer-script-command'

// Owner resolution reads optional fields its typed state omits, so keep the full owner key list.
const SCRIPT_LAUNCH_FIELDS = [
  ...workspaceOwnerKeys,
  'activeRepoId',
  'projects',
  'sshConnectionStates',
  'sshStateByEnvironment'
] as const

function resolveScriptLaunch(
  state: Pick<AppState, (typeof SCRIPT_LAUNCH_FIELDS)[number]>,
  statuses: RuntimeStatuses,
  worktreeId: string,
  node: TreeNode
) {
  const owner = node.operationOwner
  if (!owner || owner.kind === 'unresolved' || state.activeWorktreeId !== worktreeId) {
    return null
  }
  if (
    JSON.stringify(owner) !==
    JSON.stringify(getFileExplorerOperationOwnerFromState(state, worktreeId))
  ) {
    return null
  }
  const environmentId = owner.kind === 'runtime' ? owner.environmentId : null
  const fact = resolveHostPlatform(state, statuses, {
    host: parseExecutionHostId(getFileExplorerOperationExecutionHostId(owner)),
    nestedSshTargetId: null,
    sshOwnerEnvironmentId: environmentId,
    workspacePath: node.path,
    projectRuntime: () => getLocalProjectExecutionRuntimeContext(state, worktreeId)
  })
  if (fact.kind !== 'known') {
    return null
  }
  const runtimeStatus = environmentId
    ? lastVerifiedRuntimeStatus(statuses.get(environmentId))
    : null
  // Never type a PowerShell command on a route that cannot guarantee the shell override.
  if (
    fact.platform === 'win32' &&
    (fact.hostKind === 'ssh' ||
      (fact.hostKind === 'runtime' &&
        !runtimeStatus?.capabilities?.includes(
          SESSION_TABS_CREATE_TERMINAL_SHELL_RUNTIME_CAPABILITY
        )))
  ) {
    return null
  }
  const windowsHost =
    fact.hostKind === 'local'
      ? CLIENT_PLATFORM === 'win32'
      : fact.hostKind === 'runtime' && runtimeStatus?.hostPlatform === 'win32'
  const launch = buildFileExplorerScriptLaunch(node.path, fact.platform, windowsHost)
  return launch ? { ...launch, expectedRuntimeEnvironmentId: environmentId } : null
}

export function FileExplorerRunScriptItem({
  node,
  worktreeId,
  onPaneOpening
}: {
  node: TreeNode
  worktreeId: string
  onPaneOpening: () => void
}) {
  const t = useTranslate()
  const statuses = useRuntimeStatusByEnvironmentId()
  const launch = useAppStoreFields(
    SCRIPT_LAUNCH_FIELDS,
    useShallow((state) => resolveScriptLaunch(state, statuses, worktreeId, node))
  )
  if (!launch) {
    return null
  }
  return (
    <ContextMenuItem
      onSelect={() => {
        const current = resolveScriptLaunch(
          useAppStore.getState(),
          readRuntimeStatuses(),
          worktreeId,
          node
        )
        if (current) {
          onPaneOpening()
          createNewTerminalTab(worktreeId, current.shell, current)
        }
      }}
    >
      <SquareTerminal />
      {t('fileExplorer.runInTerminal', 'Run in Terminal')}
    </ContextMenuItem>
  )
}
