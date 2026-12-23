import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { RuntimeWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { placeAbsoluteTab } from '../file-ownership/absolute-tab-placement'

export async function resolveAbsoluteEditorReadPlacement(args: {
  file: OpenFile
  worktreeId?: string
  connectionId?: string
  isClientLocalTab: boolean
  runtimeEnvironmentId?: string
  readTarget: RuntimeClientTarget
  grantId?: string
  reown: (route: RuntimeWorkspaceFileRoute, environmentId: string | null) => Promise<void>
}): Promise<{ connectionId?: string; grantId?: string; pairing?: number } | null> {
  const {
    file,
    worktreeId,
    connectionId,
    isClientLocalTab,
    runtimeEnvironmentId,
    readTarget,
    reown
  } = args
  if (isClientLocalTab) {
    return { grantId: args.grantId }
  }
  const externalSshOwnerId = file.externalSshTargetId?.trim() || connectionId
  const executionHostId = externalSshOwnerId
    ? toSshExecutionHostId(externalSshOwnerId)
    : runtimeEnvironmentId
      ? toRuntimeExecutionHostId(runtimeEnvironmentId)
      : LOCAL_EXECUTION_HOST_ID
  const placement = await placeAbsoluteTab({
    state: useAppStore.getState(),
    worktreeId,
    tab: { ...file, terminalArtifactGrantId: args.grantId },
    executionHostId,
    readTarget,
    runtimeEnvironmentId
  })
  if (placement.kind === 'move') {
    await reown(placement.route, runtimeEnvironmentId ?? null)
    return null
  }
  if (placement.kind === 'grant' && !placement.readOnly) {
    useAppStore.getState().setTerminalArtifactGrant(file.id, placement.grantId)
  }
  return {
    connectionId: externalSshOwnerId ? connectionId : undefined,
    grantId: placement.kind === 'grant' ? placement.grantId : args.grantId,
    pairing: placement.kind === 'grant' ? placement.pairing : undefined
  }
}
