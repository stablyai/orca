/** Chooses what a supervised standalone server boots. A committed slot never falls through to the base tarball unproven. */
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import type { ServeRuntimeSelection } from '../../../../shared/remote-runtime/serve-supervisor/topod-local-serve-selection'
import {
  TOPOD_STANDALONE_TARBALL_CORE_ARTIFACTS,
  TOPOD_TARBALL_CORE_ARTIFACTS,
  parseTopodServerTarballManifest,
  type TopodServerTarballManifest
} from '../../../../shared/remote-runtime/serve-supervisor/topod-supervised-update-handoff'
import type { TopodActivationRecord } from '../../../../main/managed-server/activation/topod-activation-record'
import type { TopodHostTransport } from '../../../../main/managed-server/install/topod-host-transport'
import {
  computeRemoteInstallDir,
  createLocalTopodHostTransport,
  getRemoteHostPlatform,
  isRemoteInstallComplete,
  TOPOD_INSTALL_MODEL,
  readTopodActivationRecordStrict,
  readRemoteTopodBuildHash,
  recoverInterruptedTopodActivation,
  rollBackUnchangedTopodActivation
} from '../../../../main/managed-server/topod-serve-update-runtime'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { errorMessage } from '../../../../shared/errors/error-message'
import { isFile, resolveTopodSlotRuntime } from './serve-topod-pinned-runtime'
import {
  rememberSupervisorFenceTokens,
  supervisedTopodRecoveryOptions,
  supervisedTopodSlotOptions
} from './serve-topod-recovery-options'

export type ResolvedActiveTopodSlot = Extract<ServeRuntimeSelection, { kind: 'topod' }> & {
  slotDir: string
  nodeSha256: string | null
  appVersion: string
}

export type SupervisedTopodBootBlocked = {
  kind: 'blocked'
  code: string
  /** The slot the record names as active, when one could be read. */
  slot: string | null
  /** Another run or a later attempt may clear it; otherwise an operator must. */
  retry: boolean
  diagnostic: string
}

export type SupervisedTopodBoot =
  | {
      kind: 'base'
      reason:
        | 'not-node-tarball'
        | 'standalone-bun'
        | 'no-active-slot'
        | 'newer-base'
        | 'rolled-back'
    }
  | { kind: 'active'; slot: ResolvedActiveTopodSlot }
  | SupervisedTopodBootBlocked

type BootOptions = {
  appRoot: string
  userDataPath: string
  conn: TopodHostTransport
  host: RemoteHostPlatform
  log?: (line: string) => void
}

export async function readBaseTarballManifest(
  appRoot: string
): Promise<TopodServerTarballManifest | null> {
  try {
    await stat(join(appRoot, 'bin', 'topo-ide'))
    return parseTopodServerTarballManifest(await readFile(join(appRoot, 'VERSION'), 'utf8'))
  } catch {
    return null
  }
}

/** Null names what is missing through `onMissing`; a slot is usable only with its executable runtime. */
async function resolveSlot(
  options: BootOptions,
  version: string,
  appVersion: string,
  onMissing: (what: string) => void
): Promise<ResolvedActiveTopodSlot | null> {
  const slotDir = computeRemoteInstallDir(TOPOD_INSTALL_MODEL, options.userDataPath, version)
  const resolved = await resolveTopodSlotRuntime(options, slotDir)
  if (!resolved) {
    onMissing('its runtime executable')
    return null
  }
  const required = resolved.isStandalone
    ? TOPOD_STANDALONE_TARBALL_CORE_ARTIFACTS
    : TOPOD_TARBALL_CORE_ARTIFACTS
  const complete = await isRemoteInstallComplete(
    options.conn,
    { ...TOPOD_INSTALL_MODEL, requiredArtifacts: () => [...required] },
    slotDir,
    options.host
  )
  if (!complete) {
    onMissing('a required slot file')
    return null
  }
  return {
    kind: 'topod',
    runtime: resolved.runtime,
    entry: resolved.entry,
    version,
    slotDir,
    nodeSha256: resolved.nodeSha256,
    appVersion
  }
}

function compareActiveToBase(
  base: TopodServerTarballManifest | null,
  record: Pick<TopodActivationRecord, 'active' | 'activeAppVersion'>
): number | null {
  const activeApp = record.active ? record.activeAppVersion : undefined
  if (!base || !activeApp || !isValidAppVersion(activeApp) || !isValidAppVersion(base.appVersion)) {
    return null
  }
  return compareAppVersions(activeApp, base.appVersion)
}

/** True when a strictly newer manual base tarball outranks the committed active slot. */
export function baseOutranksActiveSlot(
  base: TopodServerTarballManifest | null,
  record: Pick<TopodActivationRecord, 'active' | 'activeAppVersion'>
): boolean {
  return (compareActiveToBase(base, record) ?? 0) < 0
}

/** Reconciles a journal or fence before anything reads the record; only an undo to the base hashes it. */
async function recoverInterruptedActivation(
  options: BootOptions,
  base: TopodServerTarballManifest
): Promise<SupervisedTopodBootBlocked | null> {
  const baseDir = join(options.appRoot, 'topod')
  const recovery = await recoverInterruptedTopodActivation({
    ...supervisedTopodRecoveryOptions(options),
    fallbackIncumbent: async (recordBefore) => {
      if (recordBefore.active && !baseOutranksActiveSlot(base, recordBefore)) {
        return null
      }
      return {
        version: base.topodVersion,
        remoteDir: baseDir,
        buildHash: await readRemoteTopodBuildHash(options, baseDir)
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
  options: BootOptions,
  base: TopodServerTarballManifest,
  record: TopodActivationRecord,
  missing: string
): Promise<SupervisedTopodBoot> {
  const active = record.active ?? ''
  let predecessor: ResolvedActiveTopodSlot | null = null
  const result = await rollBackUnchangedTopodActivation(supervisedTopodSlotOptions(options), {
    activeVersion: active,
    provePredecessor: async (current) => {
      if (current.previous) {
        let lacks = ''
        predecessor = await resolveSlot(
          options,
          current.previous,
          current.previousAppVersion ?? base.appVersion,
          (what) => (lacks = what)
        )
        return predecessor
          ? { runtimeDir: predecessor.slotDir }
          : { refusal: `The previous slot ${current.previous} is missing ${lacks}.` }
      }
      const baseDir = join(options.appRoot, 'topod')
      const recorded = current.previousBase
      if (!recorded) {
        return { refusal: 'The record does not identify the base build this update replaced.' }
      }
      if (
        recorded.topodVersion !== base.topodVersion ||
        recorded.buildHash !== (await readRemoteTopodBuildHash(options, baseDir))
      ) {
        return {
          refusal: `The base tarball is no longer the ${recorded.topodVersion} build this update replaced.`
        }
      }
      // The launcher hash proves identity, not that the build can still run.
      const baseArtifacts =
        base.runtime === 'standalone-bun'
          ? TOPOD_STANDALONE_TARBALL_CORE_ARTIFACTS
          : TOPOD_TARBALL_CORE_ARTIFACTS
      const present = await Promise.all([
        ...baseArtifacts.map((artifact) => isFile(join(baseDir, artifact))),
        resolveTopodSlotRuntime(options, baseDir).then((runtime) => runtime !== null)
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

export async function selectSupervisedTopodBoot(
  options: BootOptions
): Promise<SupervisedTopodBoot> {
  rememberSupervisorFenceTokens(options.userDataPath)
  const base = await readBaseTarballManifest(options.appRoot)
  if (!base) {
    return { kind: 'base', reason: 'not-node-tarball' }
  }
  let record: TopodActivationRecord
  const target = { conn: options.conn, host: options.host, remoteHome: options.userDataPath }
  try {
    // Checked first: recovery reads the record leniently and may commit over damage.
    await readTopodActivationRecordStrict(target)
    const interrupted = await recoverInterruptedActivation(options, base)
    if (interrupted) {
      return interrupted
    }
    record = await readTopodActivationRecordStrict(target)
  } catch (error) {
    return {
      kind: 'blocked',
      code: 'topod_boot_record_unreadable',
      slot: null,
      retry: false,
      diagnostic: `The server's activation state could not be read, so nothing was started and no slot was chosen: ${errorMessage(error)} The record, slots and snapshots were left unchanged; repair or remove the record to recover.`
    }
  }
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
  const slot = await resolveSlot(
    options,
    record.active,
    record.activeAppVersion ?? base.appVersion,
    (w) => (missing = w)
  )
  if (!slot) {
    return rollBackUnusableSlot(options, base, record, missing)
  }
  if (order !== null && order > 0) {
    options.log?.(
      `[serve] Active slot ${record.activeAppVersion} (${record.active}) outranks older base tarball ${base.appVersion}; booting the active slot.`
    )
  }
  return { kind: 'active', slot }
}

/** Updates are supervised on Linux x64/arm64 only; everything else boots as it always has. */
export function selectThisSupervisedTopodBoot(
  appRoot: string,
  userDataPath: string,
  log: (line: string) => void = (line) => process.stderr.write(`${line}\n`)
): Promise<SupervisedTopodBoot> {
  if (process.platform !== 'linux' || (process.arch !== 'x64' && process.arch !== 'arm64')) {
    return Promise.resolve({ kind: 'base', reason: 'not-node-tarball' })
  }
  return selectSupervisedTopodBoot({
    appRoot,
    userDataPath,
    conn: createLocalTopodHostTransport(),
    host: getRemoteHostPlatform(`linux-${process.arch}`),
    log
  })
}
