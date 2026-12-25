/** Only positive host evidence proves slot exit. Unanswered probes stay unverifiable and never authorize starting a second slot. */
import type { ServeReadiness } from '../../server/serve-readiness'
import type { OrcadActivationExpectation } from './orcad-activation-gate'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import { ORCAD_INSTALL_MODEL } from '../install/remote-install-model'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'
import { readRemoteOrcadBuildHash } from '../install/orcad-remote-build-hash'
import {
  launchOrcadSlotAndAwaitReadiness,
  OrcadActiveReadinessError,
  OrcadLaunchReadinessError,
  probeActiveOrcadReadiness
} from './orcad-active-readiness'
import {
  orcadLivenessProbeCommand,
  orcadLivenessProvenExited,
  parseOrcadLiveness,
  type OrcadLiveness
} from '../install/orcad-remote-launch'
import {
  parseOrcadStopOutcome,
  stopOrcadCommand,
  type OrcadStopOutcome
} from '../install/orcad-remote-process-control'
import {
  execOrcadRemote,
  type OrcadRemoteExecTarget
} from '../install/orcad-remote-runtime-control'
import { orcadActivationTransactionRoot } from './orcad-activation-transaction'
import { heldDataRootOwnerFromOrcadLog } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-startup-failure'
import {
  initialOrcadActivationAdmissionCommand,
  parseInitialOrcadActivationAdmission,
  type OrcadInitialActivationAdmission
} from './orcad-initial-activation-admission'

export const ORCAD_SLOT_STOP_WAIT_SECONDS = 20

export type OrcadSlotOptions = OrcadRemoteExecTarget & {
  beforeStopDispatch?: () => void
  remoteHome: string
  /** Host Node for legacy slots only; a slot's own runtime marker wins. */
  nodePath: string
  userDataDir: string
  bindHost: string
  port: number
  readinessTimeoutMs?: number
  sleep?: (ms: number) => Promise<void>
}

export type OrcadSlotIdentity = { version: string; remoteDir: string; buildHash: string }

function expectation(identity: OrcadSlotIdentity): OrcadActivationExpectation {
  return { buildHash: identity.buildHash, fullVersion: identity.version }
}

export function orcadSlotDir(options: OrcadSlotOptions, version: string): string {
  return computeRemoteInstallDir(ORCAD_INSTALL_MODEL, options.remoteHome, version)
}

/** Hash installed bytes so readiness must prove the same build. */
export async function resolveOrcadSlotIdentity(
  options: OrcadSlotOptions,
  version: string
): Promise<OrcadSlotIdentity> {
  const remoteDir = orcadSlotDir(options, version)
  return { version, remoteDir, buildHash: await readRemoteOrcadBuildHash(options, remoteDir) }
}

export async function launchOrcadSlot(
  options: OrcadSlotOptions,
  identity: OrcadSlotIdentity
): Promise<ServeReadiness> {
  try {
    return await launchOrcadSlotAndAwaitReadiness(
      options,
      {
        remoteInstallDir: identity.remoteDir,
        nodePath: options.nodePath,
        fullVersion: identity.version,
        userDataDir: options.userDataDir,
        bindHost: options.bindHost,
        port: options.port,
        // Every SSH launch is client-managed, so every one may idle out and be woken on connect.
        activationRoot: orcadActivationTransactionRoot(options.host, options.remoteHome)
      },
      expectation(identity)
    )
  } catch (error) {
    throw await withHeldDataRootCode(options, identity, error)
  }
}

/** Proves the slot serves, starting it only on proven exit. */
export async function ensureOrcadSlotServing(
  options: OrcadSlotOptions,
  identity: OrcadSlotIdentity
): Promise<ServeReadiness> {
  const liveness = parseOrcadLiveness(
    await execOrcadRemote(options, orcadLivenessProbeCommand(options.host, identity.remoteDir))
  )
  if (liveness === 'LIVE') {
    return probeActiveOrcadReadiness(
      { ...options, remoteInstallDir: identity.remoteDir },
      expectation(identity)
    )
  }
  if (!orcadLivenessProvenExited(liveness)) {
    throw new OrcadActiveReadinessError(
      'unverifiable',
      `orcad ${identity.version} process state is unverifiable.`
    )
  }
  return await launchOrcadSlot(options, identity)
}

/** orcad refused the data root to a live owner that still holds it, so retrying cannot succeed. Usually one this app didn't start; an orphan of ours is stopped the same way. */
async function withHeldDataRootCode(
  options: OrcadSlotOptions,
  identity: OrcadSlotIdentity,
  error: unknown
): Promise<unknown> {
  if (!(error instanceof OrcadLaunchReadinessError)) {
    return error
  }
  const owner = heldDataRootOwnerFromOrcadLog(error.message)
  if (!owner) {
    return error
  }
  try {
    // orcad.log is append-only, so the refusal may predate this launch; the owner it named must still be live
    // with the same start timestamp so a recycled decimal PID cannot be misattributed.
    const admission = await dataRootOwnerAdmission(options, identity.remoteDir)
    if (admission.decision !== 'defer' || admission.livePid !== owner.pid) {
      return error
    }
    if (owner.startedAt !== null && admission.liveStartedAt !== owner.startedAt) {
      return error
    }
    return new OrcadLaunchReadinessError(error.verdict, error.message, admission.code)
  } catch {
    return error
  }
}

/** `justLaunched` only for a slot this run started; otherwise the readiness PID must agree. */
export async function stopOrcadSlot(
  options: OrcadSlotOptions,
  remoteDir: string,
  justLaunched: boolean,
  expectedPid?: number
): Promise<OrcadStopOutcome> {
  return parseOrcadStopOutcome(
    await execOrcadRemote(
      options,
      stopOrcadCommand(
        options.host,
        remoteDir,
        justLaunched
          ? {
              waitSeconds: ORCAD_SLOT_STOP_WAIT_SECONDS,
              justLaunched: true,
              nodePath: options.nodePath,
              ...(expectedPid !== undefined ? { expectedPid } : {})
            }
          : { waitSeconds: ORCAD_SLOT_STOP_WAIT_SECONDS, nodePath: options.nodePath }
      ),
      options.signal,
      options.beforeStopDispatch
    )
  )
}

/** Kills a Bun server that outlasts its stop, once the host shows the PID still runs this slot; never a Node one. */
export async function stopOrcadSlotKillingStuckBun(
  options: OrcadSlotOptions,
  remoteDir: string,
  expectedPid: number | undefined
): Promise<OrcadStopOutcome> {
  const stopped = await stopOrcadSlot(options, remoteDir, true, expectedPid)
  if (stopped !== 'still-running' || expectedPid === undefined || options.host.os !== 'linux') {
    return stopped
  }
  // Its own command: one that waited out the stop first could reach the exec timeout.
  return parseOrcadStopOutcome(
    await execOrcadRemote(
      options,
      stopOrcadCommand(options.host, remoteDir, {
        waitSeconds: 0,
        justLaunched: true,
        expectedPid,
        nodePath: options.nodePath,
        killBunAfterWait: true
      })
    )
  )
}

type OrcadSlotQuiescence = 'exited' | 'other-slot-serving'

/** Prove candidate exit before replacing state and rule out another running slot, unless it already serves. Missing PID files prove nothing: SSH may drop after nohup but before $! is recorded, so inspect data-root ownership. */
export async function quiesceInterruptedOrcadSlot(
  options: OrcadSlotOptions,
  /** `null` when nothing was launched, so only `otherSlot` needs ruling out. */
  version: string | null,
  otherSlot: OrcadSlotIdentity | null
): Promise<OrcadSlotQuiescence> {
  const remoteDir = version === null ? null : orcadSlotDir(options, version)
  const stopped =
    remoteDir === null ? 'already-exited' : await stopOrcadSlot(options, remoteDir, false)
  let exited = stopped === 'stopped' || stopped === 'already-exited'
  if ((stopped === 'unknown' || stopped === 'unconfirmed') && remoteDir !== null) {
    // No verified answer, e.g. the slot died before readiness; liveness decides.
    exited = orcadLivenessProvenExited(await slotLiveness(options, remoteDir))
  }
  if (otherSlot) {
    const other = await slotLiveness(options, otherSlot.remoteDir)
    if (other === 'LIVE' && (exited || stopped === 'no-pid')) {
      // The serving slot holds the instance lock, so a PID-less launch cannot own the state.
      await probeActiveOrcadReadiness(
        { ...options, remoteInstallDir: otherSlot.remoteDir },
        expectation(otherSlot)
      )
      return 'other-slot-serving'
    }
    if (!orcadLivenessProvenExited(other)) {
      throw new OrcadActiveReadinessError(
        'unverifiable',
        `orcad ${version ?? 'candidate'} (${stopped}) and ${otherSlot.version} (${other}) cannot both be ` +
          'ruled out as owners of the shared state; it was not replaced.'
      )
    }
  }
  if (!exited && stopped === 'no-pid' && remoteDir !== null) {
    // The launched slot's own runtime may be what broke, so the other slot's can answer instead.
    const runtimeDirs = [remoteDir, ...(otherSlot ? [otherSlot.remoteDir] : [])]
    exited = await dataRootOwnersClear(options, runtimeDirs)
  }
  if (!exited) {
    throw new OrcadActiveReadinessError(
      'unverifiable',
      `orcad ${version ?? 'candidate'} could not be confirmed stopped (${stopped}); replacing its state would be unsafe.`
    )
  }
  return 'exited'
}

export async function dataRootOwnerAdmission(
  options: OrcadSlotOptions,
  remoteDir: string
): Promise<OrcadInitialActivationAdmission> {
  return parseInitialOrcadActivationAdmission(
    await execOrcadRemote(
      options,
      initialOrcadActivationAdmissionCommand(
        options.host,
        options.userDataDir,
        remoteDir,
        options.nodePath
      )
    )
  )
}

/** A dead `.orcad-pid` can name an older launcher's shell; the data-root owner records must be clear too. */
export async function slotProvenStopped(
  options: OrcadSlotOptions,
  remoteDir: string,
  /** Slots whose runtime may read the owner records when this slot's own runtime is what broke. */
  fallbackRuntimeDirs: readonly string[] = [],
  ownRuntimeAnswers = true
): Promise<boolean> {
  if (!orcadLivenessProvenExited(await slotLiveness(options, remoteDir))) {
    return false
  }
  return dataRootOwnersClear(
    options,
    ownRuntimeAnswers || fallbackRuntimeDirs.length === 0
      ? [remoteDir, ...fallbackRuntimeDirs]
      : fallbackRuntimeDirs
  )
}

async function dataRootOwnersClear(
  options: OrcadSlotOptions,
  runtimeDirs: readonly string[]
): Promise<boolean> {
  for (const dir of runtimeDirs) {
    const output = await execOrcadRemote(
      options,
      initialOrcadActivationAdmissionCommand(
        options.host,
        options.userDataDir,
        dir,
        options.nodePath
      )
    ).catch((error: unknown) => {
      // A runtime that exits non-zero answered nothing; a dropped SSH command proves nothing either way.
      if (isUnconfirmedSshCommandTermination(error)) {
        throw error
      }
      return ''
    })
    // Any runtime reads the same owner records; only a silent one (it could not start) tries the next.
    if (/^(CLEAR|LIVE |UNVERIFIABLE )/mu.test(output)) {
      return parseInitialOrcadActivationAdmission(output).decision === 'proceed'
    }
  }
  return false
}

export async function slotLiveness(
  options: OrcadSlotOptions,
  remoteDir: string
): Promise<OrcadLiveness> {
  return parseOrcadLiveness(
    await execOrcadRemote(options, orcadLivenessProbeCommand(options.host, remoteDir))
  )
}
