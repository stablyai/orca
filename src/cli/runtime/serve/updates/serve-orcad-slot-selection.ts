/** Chooses what a supervised standalone server boots. A committed slot never falls through to the base tarball unproven. */
import { join } from 'node:path'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import {
  ORCAD_STANDALONE_TARBALL_CORE_ARTIFACTS,
  ORCAD_TARBALL_CORE_ARTIFACTS
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import type { OrcadActivationRecord } from '../../../../main/managed-server/activation/orcad-activation-record'
import {
  readOrcadActivationRecordStrict,
  readRemoteOrcadBuildHash,
  recoverInterruptedOrcadActivation,
  rollBackUnchangedOrcadActivation
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import { errorMessage } from '../../../../shared/errors/error-message'
import { isFile, resolveOrcadSlotRuntime } from './serve-orcad-pinned-runtime'
import { chooseSupervisedOrcadRuntime } from './serve-orcad-runtime-choice'
import {
  resolveSupervisedOrcadSlot,
  type ResolvedActiveOrcadSlot,
  type SupervisedOrcadBootBlocked,
  type SupervisedOrcadBootOptions
} from './serve-orcad-slot-resolution'
import { readBootBase, type SupervisedOrcadBase } from './serve-orcad-supervised-base'
import {
  rememberSupervisorFenceTokens,
  supervisedOrcadRecoveryOptions,
  supervisedOrcadSlotOptions
} from './serve-orcad-recovery-options'
import {
  reportUndoneOrcadActivation,
  settleOrcadUpdateFailureNotice
} from './serve-orcad-pending-intent'

export type SupervisedOrcadBoot =
  | {
      kind: 'base'
      reason:
        | 'not-node-tarball'
        | 'standalone-bun'
        | 'no-active-slot'
        | 'newer-base'
        | 'rolled-back'
    }
  | {
      kind: 'active'
      slot: ResolvedActiveOrcadSlot
      /** The Node slot of the same version, which supervises a Bun server so its faults cannot stop both. */
      supervisor?: ResolvedActiveOrcadSlot
    }
  | SupervisedOrcadBootBlocked

function compareActiveToBase(
  base: SupervisedOrcadBase | null,
  record: Pick<OrcadActivationRecord, 'active' | 'activeAppVersion'>
): number | null {
  const activeApp = record.active ? record.activeAppVersion : undefined
  if (!base || !activeApp || !isValidAppVersion(activeApp) || !isValidAppVersion(base.appVersion)) {
    return null
  }
  return compareAppVersions(activeApp, base.appVersion)
}

/** True when a strictly newer manual base tarball outranks the committed active slot. */
export function baseOutranksActiveSlot(
  base: SupervisedOrcadBase | null,
  record: Pick<OrcadActivationRecord, 'active' | 'activeAppVersion'>
): boolean {
  return (compareActiveToBase(base, record) ?? 0) < 0
}

/** The next server must say that an accepted update failed, but failing to record it must not keep that server down. */
async function recordUpdateFailure(
  options: SupervisedOrcadBootOptions,
  record: () => Promise<void>
): Promise<void> {
  await record().catch((error: unknown) =>
    options.log?.(`[serve] Could not record that a server update failed: ${errorMessage(error)}`)
  )
}

/** Reconciles a journal or fence before anything reads the record; only an undo to the base hashes it. */
async function recoverInterruptedActivation(
  options: SupervisedOrcadBootOptions,
  base: SupervisedOrcadBase
): Promise<SupervisedOrcadBootBlocked | null> {
  const recovery = await recoverInterruptedOrcadActivation({
    ...supervisedOrcadRecoveryOptions(options),
    onActivationUndone: async ({ candidateAppVersion, startedAt }) => {
      if (candidateAppVersion) {
        await recordUpdateFailure(options, () =>
          reportUndoneOrcadActivation(options.userDataPath, {
            candidateAppVersion,
            startedAt
          })
        )
      }
    },
    fallbackIncumbent: async (recordBefore) => {
      if (recordBefore.active && !baseOutranksActiveSlot(base, recordBefore)) {
        return null
      }
      const { orcadVersion, dir } = await base.build()
      return {
        version: orcadVersion,
        remoteDir: dir,
        buildHash: await readRemoteOrcadBuildHash(options, dir)
      }
    }
  })
  if (recovery.outcome === 'none') {
    return null
  }
  if (recovery.outcome === 'recovered') {
    options.log?.(
      `[serve] Reconciled an interrupted server update (${recovery.resolution}, active ${recovery.activeVersion ?? 'base tarball'}).`
    )
    return null
  }
  return {
    kind: 'blocked',
    code: recovery.code,
    slot: null,
    retry: recovery.outcome === 'pending',
    diagnostic: `An interrupted server update is not reconciled (${recovery.code}): ${recovery.reason}`
  }
}

async function rollBackUnusableSlot(
  options: SupervisedOrcadBootOptions,
  base: SupervisedOrcadBase,
  record: OrcadActivationRecord,
  missing: string
): Promise<SupervisedOrcadBoot> {
  const active = record.active ?? ''
  let predecessor: ResolvedActiveOrcadSlot | null = null
  const result = await rollBackUnchangedOrcadActivation(supervisedOrcadSlotOptions(options), {
    activeVersion: active,
    provePredecessor: async (current) => {
      if (current.previous) {
        let lacks = ''
        predecessor = await resolveSupervisedOrcadSlot(
          options,
          current.previous,
          current.previousAppVersion ?? base.appVersion,
          (what) => (lacks = what)
        )
        return predecessor
          ? { runtimeDir: predecessor.slotDir }
          : { refusal: `The previous slot ${current.previous} is missing ${lacks}.` }
      }
      const recorded = current.previousBase
      if (!recorded) {
        return { refusal: 'The record does not identify the base build this update replaced.' }
      }
      let baseBuild
      try {
        baseBuild = await base.build()
      } catch (error) {
        return { refusal: `The base build could not be found: ${errorMessage(error)}` }
      }
      const { orcadVersion, dir: baseDir } = baseBuild
      if (
        recorded.orcadVersion !== orcadVersion ||
        recorded.buildHash !== (await readRemoteOrcadBuildHash(options, baseDir))
      ) {
        return {
          refusal: `The base tarball is no longer the ${recorded.orcadVersion} build this update replaced.`
        }
      }
      // The launcher hash proves identity, not that the build can still run.
      const baseArtifacts =
        base.runtime === 'standalone-bun'
          ? ORCAD_STANDALONE_TARBALL_CORE_ARTIFACTS
          : ORCAD_TARBALL_CORE_ARTIFACTS
      const present = await Promise.all([
        ...baseArtifacts.map((artifact) => isFile(join(baseDir, artifact))),
        resolveOrcadSlotRuntime(options, baseDir).then((runtime) => runtime !== null)
      ])
      return present.every(Boolean)
        ? { runtimeDir: baseDir }
        : { refusal: 'The base tarball is missing a file or the runtime it needs to run.' }
    }
  })
  if (result.outcome === 'refused') {
    return {
      kind: 'blocked',
      code: result.code,
      slot: active,
      retry: result.retry,
      diagnostic:
        `Active server slot ${active} is missing ${missing} and was not rolled back ` +
        `(${result.code}): ${result.reason} The activation record` +
        `${record.snapshot ? ` and snapshot ${record.snapshot.dirName}` : ''} were left unchanged.`
    }
  }
  options.log?.(
    `[serve] Active server slot ${active} is missing ${missing}; profile state is unchanged, so rolled back to ${result.record.active ?? 'the base tarball'}.`
  )
  return predecessor
    ? { kind: 'active', slot: predecessor }
    : { kind: 'base', reason: 'rolled-back' }
}

export async function selectSupervisedOrcadBoot(
  options: SupervisedOrcadBootOptions
): Promise<SupervisedOrcadBoot> {
  rememberSupervisorFenceTokens(options.userDataPath)
  const base = await readBootBase(options.appRoot, options.userDataPath)
  if (!base || base.kind === 'blocked') {
    return base ?? { kind: 'base', reason: 'not-node-tarball' }
  }
  let record: OrcadActivationRecord
  const target = { conn: options.conn, host: options.host, remoteHome: options.userDataPath }
  try {
    // Checked first: recovery reads the record leniently and may commit over damage.
    await readOrcadActivationRecordStrict(target)
    const interrupted = await recoverInterruptedActivation(options, base)
    if (interrupted) {
      return interrupted
    }
    record = await readOrcadActivationRecordStrict(target)
  } catch (error) {
    return {
      kind: 'blocked',
      code: 'orcad_boot_record_unreadable',
      slot: null,
      retry: false,
      diagnostic: `The server's activation state could not be read, so nothing was started and no slot was chosen: ${errorMessage(error)} The record, slots and snapshots were left unchanged; repair or remove the record to recover.`
    }
  }
  await recordUpdateFailure(options, () =>
    settleOrcadUpdateFailureNotice(options.userDataPath, base.appVersion)
  )
  if (!record.active) {
    return { kind: 'base', reason: 'no-active-slot' }
  }
  const order = compareActiveToBase(base, record)
  // Only a provably newer manual tarball outranks a committed slot.
  if (order !== null && order < 0) {
    options.log?.(
      `[serve] Base tarball ${base.appVersion} is newer than active slot ${record.activeAppVersion}; booting the base tarball.`
    )
    return { kind: 'base', reason: 'newer-base' }
  }
  let missing = ''
  const appVersion = record.activeAppVersion ?? base.appVersion
  let slot = await resolveSupervisedOrcadSlot(
    options,
    record.active,
    appVersion,
    (w) => (missing = w)
  )
  // A working Node slot has no other runtime to weigh.
  const paired = slot?.nodeSha256
    ? null
    : await chooseSupervisedOrcadRuntime(options, record.active, appVersion, slot ? null : missing)
  if (paired?.kind === 'node') {
    slot = paired.slot
  }
  if (!slot) {
    return rollBackUnusableSlot(options, base, record, missing)
  }
  if (order !== null && order > 0) {
    options.log?.(
      `[serve] Active slot ${record.activeAppVersion} (${record.active}) outranks older base tarball ${base.appVersion}; booting the active slot.`
    )
  }
  return { kind: 'active', slot, ...(paired?.kind === 'bun' ? { supervisor: paired.node } : {}) }
}
