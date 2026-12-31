import type { RpcContext } from '../../../core'
import { LINEAR_REFUSED_WORKSPACES_CLIENT_CAPABILITY } from '#shared/linear/linear-client-capabilities'
import type { LinearCollectionResult } from '#shared/linear/workspace-types'

type LinearCaller = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

// An older client reads a refused workspace as working and re-reads its status and lists without end.
export const linearStatusOptions = ({ clientKind, clientCapabilities }: LinearCaller) => ({
  hideRefused:
    clientKind !== undefined &&
    clientCapabilities?.includes(LINEAR_REFUSED_WORKSPACES_CLIENT_CAPABILITY) !== true
})

/** Drops the refusals in an 'all' read for a client whose status leaves those workspaces out. */
export async function withoutHiddenRefusals<T>(
  read: Promise<LinearCollectionResult<T>>,
  workspaceId: string | undefined,
  caller: LinearCaller
): Promise<LinearCollectionResult<T>> {
  const result = await read
  if (workspaceId !== 'all' || !result.errors || !linearStatusOptions(caller).hideRefused) {
    return result
  }
  const { errors, ...rest } = result
  const shown = errors.filter((error) => error.type !== 'auth')
  return shown.length > 0 ? { ...rest, errors: shown } : rest
}
