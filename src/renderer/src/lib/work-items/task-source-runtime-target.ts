import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

/**
 * Transport to a row-less source's host; a source that names no server runs on this app. The
 * unresolved-owner sentinel stays a server target so the call fails instead of running locally.
 */
export function taskSourceRuntimeTarget(
  context: Pick<TaskSourceContext, 'hostId'> | null | undefined
): RuntimeClientTarget {
  const parsed = parseExecutionHostId(context?.hostId)
  return parsed?.kind === 'runtime'
    ? { kind: 'environment', environmentId: parsed.environmentId }
    : { kind: 'local' }
}

/** The server whose account a row-less source uses; null is this app. Equal means the same host and account. */
export function taskSourceEnvironmentId(
  context: Pick<TaskSourceContext, 'hostId'> | null | undefined
): string | null {
  const target = taskSourceRuntimeTarget(context)
  return target.kind === 'environment' ? target.environmentId : null
}
