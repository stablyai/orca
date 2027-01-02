/** Installs an SSH host's active server again when its program is gone, or when it refuses to start because its own files changed. */
import type { NodeRuntimeTarget } from '#shared/node-runtime/node-runtime-pin'
import { errorMessage } from '#shared/errors/error-message'
import {
  ORCAD_ARTIFACT_IDENTITY_MESSAGE,
  ORCAD_ARTIFACTS_ALTERED_MESSAGE,
  ORCAD_PREFLIGHT_MISMATCH_MESSAGE
} from '#shared/remote-runtime/orcad-distribution/orcad-profile-preflight'
import { orcadRuntimePairOf } from '#shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { materializeOrcadArtifact } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import {
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { currentOrcadFence, OrcadFenceLostError } from '../activation/orcad-activation-fence-scope'
import { isOrcadLaunchFailure } from '../activation/orcad-launch-failure'
import {
  orcadSlotDir,
  slotLiveness,
  type OrcadSlotOptions
} from '../activation/orcad-recovery-slot'
import { readOrcadRuntimeFallbackState } from '../activation/orcad-runtime-fallback-store'
import { isSshOrcadHostTarget } from '../install/orcad-host-transport'
import type { PackedSlotSource } from '../install/upload/orcad-packed-slot-upload'
import { OrcadProgramMissingError } from '../install/orcad-remote-build-hash'
import { orcadLivenessProvenExited } from '../install/launch/orcad-remote-launch'
import { preflightInstalledOrcad } from '../install/launch/orcad-remote-preflight'
import { readOrcadRemote } from '../install/orcad-remote-runtime-control'
import {
  ORCAD_INSTALL_MODEL,
  ORCAD_STANDALONE_INSTALL_MODEL
} from '../install/remote-install-model'
import { installOrcadSlot } from './orcad-bun-deploy'
import { readOrcadBunOffer, slotVersion } from './orcad-bun-offer'
import { noteStoppedRepair } from './orcad-host-write-block'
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
  const failedStart = isOrcadLaunchFailure(failure) ? failure : null
  const refused = REFUSALS.some((text) => failedStart?.message.includes(text))
  // Windows installs write over the slot in place, which a live terminal daemon may still run from.
  if (
    (!missing && !failedStart) ||
    host.os === 'win32' ||
    !isSshOrcadHostTarget(conn.getTarget())
  ) {
    return false
  }
  if (missing?.nodeProgram === 'kept') {
    missing.repairSpent = true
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
    const target = await resolveOrcadRuntimeTarget(options)
    const damaged =
      missing !== null ||
      (refused && (await slotIsAltered(options, remoteDir, version))) ||
      !(await slotIsReadable(options, remoteDir, target))
    if (!damaged) {
      return false
    }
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
    const keepPresentNode = missing?.nodeProgram === 'gone'
    const startFence = currentOrcadFence() ?? undefined
    await installOrcadSlot(
      { ...options, ...local, target, replaceInstalled: true, keepPresentNode, startFence },
      version
    )
    attempt.ruledOut = 'It was installed again and went missing again.'
    return true
  } catch (error) {
    options.signal?.throwIfAborted()
    // Another desktop has the host now, which says nothing about this server.
    if (error instanceof OrcadFenceLostError) {
      attempts.delete(conn)
      throw error
    }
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
    noteStoppedRepair(conn, error)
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

/** Without some files the server dies before it can name them. Whole if either server kind's list is; a closed folder proves nothing. */
async function slotIsReadable(
  options: OrcadSlotOptions,
  remoteDir: string,
  target: NodeRuntimeTarget
): Promise<boolean> {
  for (const model of [ORCAD_INSTALL_MODEL, ORCAD_STANDALONE_INSTALL_MODEL]) {
    const files = model.requiredArtifacts(options.host, target).map(quotePosixShell).join(' ')
    const answer = await readOrcadRemote(
      options,
      `(cd ${quotePosixShell(remoteDir)} 2>/dev/null || exit 0; for f in ${files}; do [ -f "$f" ] && [ -r "$f" ] || exit 1; done) && echo OK || echo MISSING`
    )
    if (answer.trim() === 'OK') {
      return true
    }
  }
  return false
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
