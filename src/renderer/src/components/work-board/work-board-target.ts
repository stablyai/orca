import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { FileExplorerOperationOwner } from '../right-sidebar/file-explorer/tree/file-explorer-types'

/** The Orca runtime that keeps a workspace's orchestration records. SSH folders are run from this Orca. */
export function workBoardTarget(owner: FileExplorerOperationOwner): RuntimeClientTarget | null {
  switch (owner.kind) {
    case 'runtime':
      return runtimeTargetForOwnerEnvironment(owner.environmentId)
    case 'local':
    case 'ssh':
      return { kind: 'local' }
    case 'unresolved':
      return null
  }
}
