import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { placeAbsoluteTab } from '../file-ownership/absolute-tab-placement'
import type { FileContent } from './editor-panel-content-types'

/**
 * Atomically converges a clean restored tab to read-only alongside its verified remote
 * `runtimeEnvironmentId` before acquiring the file operation, so refreshes stay remote.
 */
function convergeRestoredReadOnlyGrantTab(
  fileId: string,
  runtimeEnvironmentId: string | undefined,
  matches: (file: OpenFile) => boolean
): OpenFile | undefined {
  useAppStore.getState().markCleanFileReadOnly(fileId, runtimeEnvironmentId)
  const converged = useAppStore.getState().openFiles.find((file) => file.id === fileId)
  return converged && matches(converged) ? converged : undefined
}

export async function resolveRestoredAbsoluteTabLoad(args: {
  id: string
  worktreeId: string | null | undefined
  connectionId: string | undefined
  isClientLocalTab: boolean
  readOwnerEnvironmentId: string | undefined
  readTarget: RuntimeClientTarget
  readGrantId: string | undefined
  restoredOpenFile: OpenFile
  requestCurrent: () => boolean
  matchesRequest: (file: OpenFile) => boolean
  reownRestoredFile: (
    route: RuntimeWorkspaceFileRoute,
    runtimeEnvironmentId: string | null,
    clearReadOnly?: boolean
  ) => Promise<void>
}): Promise<
  | { done: true }
  | {
      done: false
      readConnectionId: string | undefined
      readGrantId: string | undefined
      readGrantPairing: number | undefined
      readGrantReadOnly: boolean
      converged: OpenFile | undefined
    }
> {
  const {
    id,
    worktreeId,
    connectionId,
    isClientLocalTab,
    readOwnerEnvironmentId,
    readTarget,
    restoredOpenFile,
    requestCurrent,
    matchesRequest,
    reownRestoredFile
  } = args
  // Absolute paths in SSH workspaces belong to their resolved host, including legacy tabs without terminal-link stamps.
  const externalSshOwnerId =
    restoredOpenFile.externalSshTargetId?.trim() || (isClientLocalTab ? undefined : connectionId)
  const runtimeEnvironmentId = isClientLocalTab ? undefined : readOwnerEnvironmentId
  if (isClientLocalTab) {
    return {
      done: false,
      readConnectionId: undefined,
      readGrantId: args.readGrantId,
      readGrantPairing: undefined,
      readGrantReadOnly: false,
      converged: undefined
    }
  }
  const executionHostId = externalSshOwnerId
    ? toSshExecutionHostId(externalSshOwnerId)
    : runtimeEnvironmentId
      ? toRuntimeExecutionHostId(runtimeEnvironmentId)
      : LOCAL_EXECUTION_HOST_ID
  const placement = await placeAbsoluteTab({
    state: useAppStore.getState(),
    worktreeId,
    tab: { ...restoredOpenFile, terminalArtifactGrantId: args.readGrantId },
    executionHostId,
    readTarget,
    runtimeEnvironmentId
  })
  if (!requestCurrent()) {
    return { done: true }
  }
  if (placement.kind === 'move') {
    await reownRestoredFile(
      placement.route,
      runtimeEnvironmentId ?? null,
      placement.clearReadOnly === true
    )
    return { done: true }
  }
  let readGrantId = args.readGrantId
  let readGrantPairing: number | undefined
  let readGrantReadOnly = false
  let converged: OpenFile | undefined
  if (placement.kind === 'grant') {
    readGrantId = placement.grantId
    readGrantPairing = placement.pairing
    readGrantReadOnly = placement.readOnly
    // Why: a read-only grant stays off the tab, so its save asks the host again and is refused.
    if (placement.readOnly) {
      converged = convergeRestoredReadOnlyGrantTab(id, readOwnerEnvironmentId, matchesRequest)
    } else {
      useAppStore.getState().setTerminalArtifactGrant(id, readGrantId)
    }
  }
  return {
    done: false,
    // Client-local external tabs must stay off the workspace’s SSH host.
    readConnectionId: externalSshOwnerId ? connectionId : undefined,
    readGrantId,
    readGrantPairing,
    readGrantReadOnly,
    converged
  }
}

/**
 * Reconciles the tab's grant after a read settles, returning the effective `FileContent`
 * (including `byteSource` for binary viewers and `readOnly` for read-only grants).
 */
export function reconcileLoadedEditorFileGrant(args: {
  fileId: string
  readArgs: RuntimeFileReadArgs
  readGrantId: string | undefined
  readGrantReadOnly: boolean
  result: FileContent
}): { effectiveResult: FileContent; loaded: FileContent } {
  const { fileId, readArgs, readGrantId, readGrantReadOnly, result } = args
  const servedGrantId = result.terminalArtifactGrantId
  const state = useAppStore.getState()
  const tabGrantId = state.openFiles.find((file) => file.id === fileId)?.terminalArtifactGrantId
  // Why: the read renews a lapsed grant; keep the tab on it, as a save that renews one does. A
  // read-only copy stays off the tab, as a read-only grant does, so the next read still says so.
  if (
    servedGrantId &&
    !result.readOnly &&
    !readGrantReadOnly &&
    tabGrantId === readGrantId &&
    tabGrantId &&
    servedGrantId !== tabGrantId
  ) {
    state.setTerminalArtifactGrant(fileId, servedGrantId)
  }
  // Why: a bytes custom editor pages a binary file on the same route, a granted one through the grant that served it.
  const byteSource = result.isBinary
    ? servedGrantId
      ? { ...readArgs, terminalArtifactGrantId: servedGrantId }
      : readArgs
    : null
  const effectiveResult =
    readGrantReadOnly && !result.readOnly ? { ...result, readOnly: true as const } : result
  const loaded = byteSource ? { ...effectiveResult, byteSource } : effectiveResult
  return { effectiveResult, loaded }
}
