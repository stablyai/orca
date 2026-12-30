import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { AutomaticWorkResumePreview } from '../../../../../shared/terminal/pty/admission/spawn-admission-contract'
import { RUNTIME_AUTOMATIC_WORK_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/host-runtime-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'
import { runtimeTargetForOwnerEnvironment } from '../../rpc/targets/runtime-client-target'

type HostResumePreview = AutomaticWorkResumePreview | 'legacy'

const previews = new Map<string | null, Promise<HostResumePreview | null>>()

// Sleeping panes on the same host share one in-flight status read.
export function canResumeHostAutomaticRestores(
  environmentId: string | null
): Promise<HostResumePreview | null> {
  const existing = previews.get(environmentId)
  if (existing) {
    return existing
  }
  const pending = readPausedHost(environmentId).finally(() => previews.delete(environmentId))
  previews.set(environmentId, pending)
  return pending
}

async function readPausedHost(environmentId: string | null): Promise<HostResumePreview | null> {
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
    const { automaticWork } = await callRuntimeRpc(
      runtimeTargetForOwnerEnvironment(environmentId),
      'runtime.automaticWork.status'
    )
    if (automaticWork?.mode.kind !== 'paused') {
      return null
    }
    if (automaticWork.daemonNonce === undefined) {
      // Early remote v1 hosts accept only a parameterless resume.
      return environmentId ? 'legacy' : null
    }
    return {
      daemonNonce: automaticWork.daemonNonce,
      legacyDaemonNonces: automaticWork.legacyDaemonNonces
    }
  } catch {
    return null
  }
}

/** Clears the host's automatic-restore pause; sleeping panes still resume one by one. */
export async function resumeHostAutomaticRestores(
  environmentId: string | null,
  preview: HostResumePreview
): Promise<void> {
  await callRuntimeRpc<RpcResultByMethod['runtime.automaticWork.resume']>(
    runtimeTargetForOwnerEnvironment(environmentId),
    'runtime.automaticWork.resume',
    preview === 'legacy'
      ? undefined
      : (preview satisfies RpcSendParamsExcept<
          'runtime.automaticWork.resume',
          'legacyDaemonNonces'
        >)
  )
}
