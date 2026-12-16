import type {
  AutomaticWorkStatus,
  AutomaticWorkResumePreview
} from '../../../../../shared/terminal/pty/admission/spawn-admission-contract'
import { RUNTIME_AUTOMATIC_WORK_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/host-runtime-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'
import { runtimeTargetForOwnerEnvironment } from '../../rpc/targets/runtime-client-target'

const previews = new Map<string | null, Promise<AutomaticWorkResumePreview | null>>()

// Sleeping panes on the same host share one in-flight status read.
export function canResumeHostAutomaticRestores(
  environmentId: string | null
): Promise<AutomaticWorkResumePreview | null> {
  const existing = previews.get(environmentId)
  if (existing) {
    return existing
  }
  const pending = readPausedHost(environmentId).finally(() => previews.delete(environmentId))
  previews.set(environmentId, pending)
  return pending
}

async function readPausedHost(
  environmentId: string | null
): Promise<AutomaticWorkResumePreview | null> {
  try {
    if (
      environmentId &&
      !(await runtimeEnvironmentSupportsCapability(
        environmentId,
        RUNTIME_AUTOMATIC_WORK_RUNTIME_CAPABILITY
      ))
    ) {
      return null
    }
    const { automaticWork } = await callRuntimeRpc<{ automaticWork: AutomaticWorkStatus | null }>(
      runtimeTargetForOwnerEnvironment(environmentId),
      'runtime.automaticWork.status'
    )
    return automaticWork?.daemonNonce && automaticWork.mode.kind === 'paused'
      ? {
          daemonNonce: automaticWork.daemonNonce,
          legacyDaemonNonces: automaticWork.legacyDaemonNonces
        }
      : null
  } catch {
    return null
  }
}

/** Clears the host's automatic-restore pause; sleeping panes still resume one by one. */
export async function resumeHostAutomaticRestores(
  environmentId: string | null,
  preview: AutomaticWorkResumePreview
): Promise<void> {
  await callRuntimeRpc(
    runtimeTargetForOwnerEnvironment(environmentId),
    'runtime.automaticWork.resume',
    preview
  )
}
