/** Installs an SSH host's active server again when its program is gone, or when it refuses to start because its own files changed. */
import type { NodeRuntimeTarget } from '#shared/node-runtime/node-runtime-pin'
import { errorMessage } from '#shared/errors/error-message'
import {
  ORCAD_ARTIFACT_IDENTITY_MESSAGE,
  ORCAD_ARTIFACTS_ALTERED_MESSAGE,
  ORCAD_PREFLIGHT_MISMATCH_MESSAGE
} from '#shared/remote-runtime/orcad-distribution/orcad-profile-preflight'
import { orcadRuntimePairOf } from '#shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import { materializeOrcadArtifact } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import {
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { isOrcadLaunchFailure } from '../activation/orcad-launch-failure'
import {
  orcadSlotDir,
  slotLiveness,
  type OrcadSlotOptions
} from '../activation/orcad-recovery-slot'
import { readOrcadRuntimeFallbackState } from '../activation/orcad-runtime-fallback-store'
import { isSshOrcadHostTarget } from '../install/orcad-host-transport'
import type { PackedSlotSource } from '../install/orcad-packed-slot-upload'
import { OrcadProgramMissingError } from '../install/orcad-remote-build-hash'
import { orcadLivenessProvenExited } from '../install/orcad-remote-launch'
import { preflightInstalledOrcad } from '../install/orcad-remote-preflight'
import { installOrcadSlot } from './orcad-bun-deploy'
import { readOrcadBunOffer, slotVersion } from './orcad-bun-offer'
import { resolveOrcadRuntimeTarget } from './orcad-runtime-target'

/** `ruledOut` says why no further try can help; null while only the host or the link stood in the way. */
type RepairAttempt = { generation: number; ruledOut: string | null }

type LocalSlot = { localOrcadDir: string; packed?: PackedSlotSource }

/** What a server says when a file is missing, and when one has other content. */
const REFUSALS = [ORCAD_ARTIFACTS_ALTERED_MESSAGE, ORCAD_ARTIFACT_IDENTITY_MESSAGE]

/** One try per SSH connection, so a host that cannot be repaired is not uploaded to again and again. */
const attempts = new WeakMap<object, RepairAttempt>()

/** The host's own trouble, which says nothing about the server that was being installed. */
const HOST_REFUSES_WRITES =
  /no space left|quota exceeded|permission denied|not permitted|read-only file system/iu

/** Call under the activation fence. True once the files were installed again; false leaves the first failure to report. */
export async function repairAlteredOrcadSlot(
  options: OrcadSlotOptions,
  version: string,
  failure: unknown
): Promise<boolean> {
  const { conn, host } = options
  const missing = failure instanceof OrcadProgramMissingError ? failure : null
  const refused =
    isOrcadLaunchFailure(failure) && REFUSALS.some((text) => failure.message.includes(text))
  // Windows installs write over the slot in place, which a live terminal daemon may still run from.
  if ((!missing && !refused) || host.os === 'win32' || !isSshOrcadHostTarget(conn.getTarget())) {
    return false
  }
  const generation = conn.getConnectGeneration()
  const earlier = attempts.get(conn)
  if (earlier?.generation === generation) {
    ruleOutRepair(missing, earlier.ruledOut)
    return false
  }
  const attempt: RepairAttempt = { generation, ruledOut: null }
  const label = conn.getTarget().label
  const remoteDir = orcadSlotDir(options, version)
  try {
    if (!missing && !(await slotIsAltered(options, remoteDir, version))) {
      return false
    }
    const target = await resolveOrcadRuntimeTarget(options)
    const local = await localCopyOf(options, target, version)
    if (!local) {
      ruleOutRepair(missing, 'This app has no copy of that server to install.')
      return false
    }
    // Asked last: only a server proven stopped may have its files replaced.
    if (!orcadLivenessProvenExited(await slotLiveness(options, remoteDir))) {
      return false
    }
    attempts.set(conn, attempt)
    console.warn(`[orcad] Server files on ${label} are missing or altered; installing them again.`)
    await installOrcadSlot({ ...options, ...local, target, replaceInstalled: true }, version)
    attempt.ruledOut = 'It was installed again and went missing again.'
    return true
  } catch (error) {
    options.signal?.throwIfAborted()
    // The host may still be writing, so the fence must stay.
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    const reason = errorMessage(error)
    if (
      attempts.get(conn) === attempt &&
      isSshCommandExitError(error) &&
      !HOST_REFUSES_WRITES.test(reason)
    ) {
      attempt.ruledOut = reason
      ruleOutRepair(missing, reason)
    }
    console.warn(`[orcad] Could not repair the server files on ${label}: ${reason}`)
    return false
  }
}

function ruleOutRepair(missing: OrcadProgramMissingError | null, reason: string | null): void {
  if (missing) {
    missing.repairRuledOut = reason
    missing.repairSpent = true
  }
}

/** The log the failure quotes may still show an older start's refusal, so the slot is asked again. */
async function slotIsAltered(
  options: OrcadSlotOptions,
  remoteDir: string,
  version: string
): Promise<boolean> {
  try {
    await preflightInstalledOrcad({ ...options, remoteInstallDir: remoteDir, fullVersion: version })
    return false
  } catch (error) {
    const message = errorMessage(error)
    if (message === ORCAD_PREFLIGHT_MISMATCH_MESSAGE) {
      return true
    }
    if (!isSshCommandExitError(error)) {
      throw error
    }
    return message.includes(ORCAD_ARTIFACTS_ALTERED_MESSAGE)
  }
}

/** Null when this app does not carry the version the host runs. */
async function localCopyOf(
  options: OrcadSlotOptions,
  target: NodeRuntimeTarget,
  version: string
): Promise<LocalSlot | null> {
  const { signal } = options
  const unusable = (error: unknown): null => {
    signal?.throwIfAborted()
    console.warn(`[orcad] Could not read this app's own server files: ${errorMessage(error)}`)
    return null
  }
  const node = await materializeOrcadArtifact(target, { signal }).catch(unusable)
  if (node && (await slotVersion(node)) === version) {
    return { localOrcadDir: node }
  }
  const offer =
    options.host.os === 'linux' ? await readOrcadBunOffer(target, signal).catch(unusable) : null
  if (offer?.version !== version) {
    return null
  }
  if (!offer.packed) {
    return { localOrcadDir: offer.localOrcadDir }
  }
  const state = await readOrcadRuntimeFallbackState(options)
  const partner = state && orcadRuntimePairOf(state, version)
  return (
    partner && {
      localOrcadDir: offer.localOrcadDir,
      packed: { slot: offer.packed, nodeSlotDir: orcadSlotDir(options, partner.node) }
    }
  )
}
