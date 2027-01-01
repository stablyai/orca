// One exec asks both "is the pinned runtime cached?" and "is this slot complete?".
import type { NodeRuntimeTarget } from '#shared/node-runtime/node-runtime-pin'
import type { OrcadHostTransport } from '../orcad-host-transport'
import {
  REMOTE_NODE_RUNTIME_MISSING,
  REMOTE_NODE_RUNTIME_READY
} from '../node-runtime/orcad-remote-node-runtime-report'
import {
  completeProbeSucceeded,
  probeRemoteInstallCompleteCommand
} from './remote-install-completeness-command'
import {
  execCommand,
  isSshExecTimeout,
  isUnconfirmedSshCommandTermination
} from '../../../ssh/remote-exec/remote-exec-command'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'
import {
  NODE_RUNTIME_PROMOTE_TIMEOUT_MS,
  probeRemoteNodeRuntimeCommand,
  remoteNodeRuntimeDir
} from '../node-runtime/orcad-remote-node-runtime'
import { recordedRemoteNodeRuntimeProbeCommand } from '../node-runtime/orcad-remote-node-runtime-recorded-probe'
import { relayGcClaimPath } from '../cleanup/remote-install-gc-claim'
import { ORCAD_INSTALL_MODEL } from '../remote-install-model'

const SECTION_END = '__ORCA_CACHED_SLOT_PROBE_END__'

/** `recordedRuntime` is the WSL opt-in that trusts a recorded stat signature; otherwise it hashes. */
function cachedOrcadSlotProbeCommand(
  host: RemoteHostPlatform,
  remoteDir: string,
  target: NodeRuntimeTarget,
  recordedRuntime: boolean,
  checkStages = false
): string {
  const runtimeDir = remoteNodeRuntimeDir(host, remoteDir, target)
  const runtimeProbe = recordedRuntime
    ? recordedRemoteNodeRuntimeProbeCommand
    : probeRemoteNodeRuntimeCommand
  return [
    runtimeProbe(host, runtimeDir, target),
    `printf '\\n%s\\n' ${SECTION_END}`,
    probeRemoteInstallCompleteCommand(
      host,
      remoteDir,
      [
        ...ORCAD_INSTALL_MODEL.requiredArtifacts(host, target),
        ORCAD_INSTALL_MODEL.installCompleteFilename
      ],
      checkStages,
      // A held cleanup claim means GC may be deleting the slot: never report it reusable.
      relayGcClaimPath(remoteDir)
    )
  ].join('; ')
}

/** Null when the host did not answer both (Windows never does); the separate probes then run. */
export async function readCachedOrcadSlotState(
  options: {
    conn: OrcadHostTransport
    host: RemoteHostPlatform
    target: NodeRuntimeTarget
    recordedNodeRuntimeProbe?: boolean
    signal?: AbortSignal
  },
  remoteDir: string,
  onStages?: () => void
): Promise<{ runtimeReady: boolean; slotComplete: boolean } | null> {
  if (isWindowsRemoteHost(options.host)) {
    return null
  }
  try {
    const output = await execCommand(
      options.conn,
      cachedOrcadSlotProbeCommand(
        options.host,
        remoteDir,
        options.target,
        options.recordedNodeRuntimeProbe === true,
        Boolean(onStages)
      ),
      { signal: options.signal, timeoutMs: NODE_RUNTIME_PROMOTE_TIMEOUT_MS, wrapCommand: true }
    )
    const [runtimeOutput, install, ...rest] = output.split(`\n${SECTION_END}\n`)
    const runtime = runtimeOutput?.trim()
    if (
      install === undefined ||
      rest.length > 0 ||
      (runtime !== REMOTE_NODE_RUNTIME_READY && runtime !== REMOTE_NODE_RUNTIME_MISSING)
    ) {
      return null
    }
    return {
      runtimeReady: runtime === REMOTE_NODE_RUNTIME_READY,
      slotComplete: completeProbeSucceeded(install, onStages)
    }
  } catch (error) {
    // A host that stopped answering would only make the separate probes time out too.
    if (isSshExecTimeout(error) || isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    options.signal?.throwIfAborted()
    return null
  }
}
