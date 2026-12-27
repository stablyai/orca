/** Restore changed state only after proven slot exit and operator consent: a launched RPC server may have created terminals the stopped host cannot census, making the snapshot stale. Use the same rule for failure and crash recovery. */
import { execOrcadStateMutation } from '../host-state/orcad-state-mutation-exec'
import { orcadRemoteBaseDir } from '../install/orcad-remote-windows-node'
import type { ServeReadiness } from '../../server/serve-readiness'
import { RELAY_REMOTE_DIR } from '../install/remote-install-root'
import { ORCAD_STATE_SNAPSHOT_DIR, type OrcadActivationRecord } from './orcad-activation-record'
import type { OrcadActivateTransaction, OrcadSnapshotVerdict } from './orcad-activation-transaction'
import type {
  OrcadCandidateProcess,
  OrcadCandidateStop
} from './orcad-foreground-candidate-process'
import {
  clearOrcadStateSnapshotMembersCommand,
  compareOrcadStateSnapshotCommand,
  orcadSnapshotIsUnchanged,
  parseOrcadSnapshotRestore,
  restoreOrcadStateSnapshotCommand
} from '../host-state/orcad-state-snapshot'
import { execOrcadRemote } from '../install/orcad-remote-runtime-control'
import type { OrcadSlotProcess } from '../install/orcad-never-ready-process'
import {
  dataRootOwnerAdmission,
  ensureOrcadSlotServing,
  launchOrcadSlot,
  quiesceInterruptedOrcadSlot,
  type OrcadSlotIdentity,
  type OrcadSlotOptions
} from './orcad-recovery-slot'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { ORCAD_RECOVERY_CHANGED_STATE_CODE } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'

export type OrcadIncumbentRecoveryOptions = OrcadSlotOptions & {
  /** The operator accepted restoring the snapshot over state a launched build changed. */
  acceptChangedState?: boolean
  /** A foreground supervisor starts the recovered slot itself. */
  skipIncumbentLaunch?: boolean
  /** The base tarball a standalone cutover started from (including a newer manual base over an older record); resolved only when an undo needs it. */
  fallbackIncumbent?: (recordBefore: OrcadActivationRecord) => Promise<OrcadSlotIdentity | null>
  /** Stops the journaled foreground candidate, and only that process, before a transaction is reconciled. */
  stopForegroundCandidate?: (candidate: OrcadCandidateProcess) => Promise<OrcadCandidateStop>
  /** True only while that journaled foreground candidate is the last owner the state had: nothing but its start can have changed it. */
  changedOnlyByCandidate?: (candidate: OrcadCandidateProcess) => Promise<boolean>
  /** Told of an undone activation while its journal still exists, so a crash repeats the report instead of losing it. */
  onActivationUndone?: (transaction: OrcadActivateTransaction) => Promise<void>
  /** Excludes every other reader and writer of the state while it is checked and replaced. */
  holdExclusiveState?: <T>(run: () => Promise<T>) => Promise<T>
}

export type OrcadFailedStart = {
  process: OrcadSlotProcess | null
  /** Runs once the build is proven stopped, before the previous one starts. */
  onStopped: () => Promise<void>
}

type OrcadIncumbentRecovery =
  | { outcome: 'restored'; readiness: ServeReadiness | null }
  | { outcome: 'refused'; verdict: 'live' | 'unverifiable'; code: string; reason: string }

export function orcadSnapshotPath(options: OrcadSlotOptions, dirName: string): string {
  return joinRemotePath(
    options.host,
    options.remoteHome,
    RELAY_REMOTE_DIR,
    ORCAD_STATE_SNAPSHOT_DIR,
    dirName
  )
}

/** Unverifiable steps throw so the caller retains the fence. */
export async function recoverOrcadIncumbent(
  options: OrcadIncumbentRecoveryOptions,
  input: {
    transactionStartedAt: string
    launchedVersion: string | null
    incumbent: OrcadSlotIdentity | null
    restoreState: OrcadSnapshotVerdict | null
    /** Rollback may restore a different snapshot from the launched slot's starting state. */
    launchedFromState?: OrcadSnapshotVerdict | null
    /** This run itself proved both slots exited, so no fresh liveness probe is needed. */
    slotsProvenExited?: boolean
    candidateProcess?: OrcadCandidateProcess
    /** The launched build failed its start, whose process may still run. */
    failedStart?: OrcadFailedStart
  }
): Promise<OrcadIncumbentRecovery> {
  // With no state to check or replace there is nothing to exclude anyone from.
  const hold = (input.restoreState && options.holdExclusiveState) || ((run) => run())
  // The ownership probe and the replacement share one hold, so no owner can arrive between them.
  const refusal = await hold(async () => {
    const quiescence =
      input.slotsProvenExited || !input.restoreState
        ? 'exited'
        : await quiesceInterruptedOrcadSlot(
            options,
            input.launchedVersion,
            input.incumbent,
            input.failedStart?.process
          )
    if (quiescence === 'exited') {
      await input.failedStart?.onStopped()
    }
    // With no incumbent there is no older reader to protect; the record names nothing to serve.
    if (quiescence === 'exited' && input.restoreState && input.incumbent) {
      // Slot PID files say nothing about a foreground server, so the profile's own owner records must be clear.
      const owner = options.holdExclusiveState
        ? await dataRootOwnerAdmission(options, input.incumbent.remoteDir)
        : null
      if (owner && owner.decision !== 'proceed') {
        return {
          outcome: 'refused',
          verdict: 'live',
          code: owner.code,
          reason: owner.reason
        } as const
      }
      const decision = input.launchedVersion
        ? await decideChangedStateRestore(
            options,
            input.launchedFromState ?? input.restoreState,
            input.candidateProcess
          )
        : 'restore'
      if (decision !== 'restore' && decision !== 'unchanged') {
        return decision
      }
      // A launched slot that left its starting state untouched still sits on a root to replace.
      if (decision === 'restore' || input.launchedFromState) {
        await restoreState(options, input.restoreState)
      }
    }
    return null
  })
  if (refusal) {
    return refusal
  }
  if (!input.incumbent || options.skipIncumbentLaunch) {
    return { outcome: 'restored', readiness: null }
  }
  return {
    outcome: 'restored',
    readiness: input.slotsProvenExited
      ? await launchOrcadSlot(options, input.incumbent)
      : await ensureOrcadSlotServing(options, input.incumbent)
  }
}

async function decideChangedStateRestore(
  options: OrcadIncumbentRecoveryOptions,
  state: OrcadSnapshotVerdict,
  candidate: OrcadCandidateProcess | undefined
): Promise<'unchanged' | 'restore' | Extract<OrcadIncumbentRecovery, { outcome: 'refused' }>> {
  if (state.state === 'captured') {
    const snapshotDir = orcadSnapshotPath(options, state.dirName)
    // A lost read-only comparison can conservatively mean changed.
    const comparison = await execOrcadRemote(
      options,
      compareOrcadStateSnapshotCommand(
        options.host,
        options.userDataDir,
        snapshotDir,
        orcadRemoteBaseDir(options.host, options.remoteHome)
      )
    ).catch(() => '')
    if (orcadSnapshotIsUnchanged(comparison)) {
      return 'unchanged'
    }
  }
  // An uncommitted foreground candidate served nobody, so what it alone wrote needs no consent to discard.
  if (
    options.acceptChangedState ||
    (candidate && (await options.changedOnlyByCandidate?.(candidate)))
  ) {
    return 'restore'
  }
  const retained =
    state.state === 'captured' ? ` at ${orcadSnapshotPath(options, state.dirName)}` : ''
  return {
    outcome: 'refused',
    verdict: 'unverifiable',
    code: ORCAD_RECOVERY_CHANGED_STATE_CODE,
    reason:
      'The launched build is stopped, but it changed profile state (or the change could not be ' +
      'checked), so the previous build was not restarted against it and this host serves ' +
      'nothing. Recover to restore the prelaunch snapshot' +
      `${retained} and restart the previous build; terminals the launched build started keep ` +
      'running but drop out of the restored state.'
  }
}

async function restoreState(options: OrcadSlotOptions, state: OrcadSnapshotVerdict): Promise<void> {
  if (state.state === 'pending') {
    throw new Error('The interrupted transaction has no durable snapshot verdict.')
  }
  const command =
    state.state === 'captured'
      ? restoreOrcadStateSnapshotCommand(
          options.host,
          options.userDataDir,
          orcadSnapshotPath(options, state.dirName),
          orcadRemoteBaseDir(options.host, options.remoteHome)
        )
      : clearOrcadStateSnapshotMembersCommand(
          options.host,
          options.userDataDir,
          orcadRemoteBaseDir(options.host, options.remoteHome)
        )
  const restored = parseOrcadSnapshotRestore(await execOrcadStateMutation(options, command))
  if (restored !== 'restored') {
    throw new Error(`The prelaunch state could not be restored (${restored}).`)
  }
}
