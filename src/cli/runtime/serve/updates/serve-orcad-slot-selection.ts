/** Chooses what a supervised standalone server boots. A committed slot never falls through to the base tarball unproven. */
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import { ORCAD_SERVER_ENTRY_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import type { ServeRuntimeSelection } from '../../../../shared/remote-runtime/serve-supervisor/orcad-local-serve-selection'
import {
  ORCAD_TARBALL_CORE_ARTIFACTS,
  parseOrcadServerTarballManifest,
  type OrcadServerTarballManifest
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import type { OrcadActivationRecord } from '../../../../main/managed-server/activation/orcad-activation-record'
import type { OrcadSlotOptions } from '../../../../main/managed-server/activation/orcad-recovery-slot'
import type { OrcadHostTransport } from '../../../../main/managed-server/install/orcad-host-transport'
import {
  computeRemoteInstallDir,
  createLocalOrcadHostTransport,
  getRemoteHostPlatform,
  isRemoteInstallComplete,
  ORCAD_INSTALL_MODEL,
  readOrcadActivationRecordStrict,
  readRemoteOrcadBuildHash,
  recoverInterruptedOrcadActivation,
  rollBackUnchangedOrcadActivation
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { errorMessage } from '../../../../shared/errors/error-message'
import { isFile, pinnedNodeRuntime } from './serve-orcad-pinned-runtime'

export type ResolvedActiveOrcadSlot = Extract<ServeRuntimeSelection, { kind: 'orcad' }> & {
  slotDir: string
  nodeSha256: string
  appVersion: string
}

export type SupervisedOrcadBootBlocked = {
  kind: 'blocked'
  code: string
  /** The slot the record names as active, when one could be read. */
  slot: string | null
  /** Another run or a later attempt may clear it; otherwise an operator must. */
  retry: boolean
  diagnostic: string
}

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
  | { kind: 'active'; slot: ResolvedActiveOrcadSlot }
  | SupervisedOrcadBootBlocked

type BootOptions = {
  appRoot: string
  userDataPath: string
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  log?: (line: string) => void
}

type NodeTarball = Extract<OrcadServerTarballManifest, { runtime: 'node' }>

export async function readBaseTarballManifest(
  appRoot: string
): Promise<OrcadServerTarballManifest | null> {
  try {
    const [raw] = await Promise.all([
      readFile(join(appRoot, 'VERSION'), 'utf8'),
      stat(join(appRoot, 'bin', 'orca-ide'))
    ])
    return parseOrcadServerTarballManifest(raw)
  } catch {
    return null
  }
}

function slotOptions(options: BootOptions): OrcadSlotOptions {
  return {
    conn: options.conn,
    host: options.host,
    remoteHome: options.userDataPath,
    userDataDir: options.userDataPath,
    nodePath: process.execPath,
    bindHost: '127.0.0.1',
    port: 0
  }
}

/** Null names what is missing through `onMissing`; a slot is usable only with its pinned Node. */
async function resolveSlot(
  options: BootOptions,
  version: string,
  appVersion: string,
  onMissing: (what: string) => void
): Promise<ResolvedActiveOrcadSlot | null> {
  const slotDir = computeRemoteInstallDir(ORCAD_INSTALL_MODEL, options.userDataPath, version)
  const complete = await isRemoteInstallComplete(
    options.conn,
    { ...ORCAD_INSTALL_MODEL, requiredArtifacts: () => [...ORCAD_TARBALL_CORE_ARTIFACTS] },
    slotDir,
    options.host
  )
  if (!complete) {
    onMissing('a required slot file')
    return null
  }
  const pinned = await pinnedNodeRuntime(options, slotDir)
  if (!pinned) {
    onMissing('its pinned Node runtime')
    return null
  }
  const { runtime, nodeSha256 } = pinned
  return {
    kind: 'orcad',
    runtime,
    entry: join(slotDir, ORCAD_SERVER_ENTRY_FILENAME),
    version,
    slotDir,
    nodeSha256,
    appVersion
  }
}

/** Reconciles a journal or fence before anything reads the record; only an undo to the base hashes it. */
async function recoverInterruptedActivation(
  options: BootOptions,
  base: NodeTarball
): Promise<SupervisedOrcadBootBlocked | null> {
  const baseDir = join(options.appRoot, 'orcad')
  const recovery = await recoverInterruptedOrcadActivation({
    ...slotOptions(options),
    skipIncumbentLaunch: true,
    fallbackIncumbent: async () => ({
      version: base.orcadVersion,
      remoteDir: baseDir,
      buildHash: await readRemoteOrcadBuildHash(options, baseDir)
    })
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
  base: NodeTarball,
  record: OrcadActivationRecord,
  missing: string
): Promise<SupervisedOrcadBoot> {
  const active = record.active ?? ''
  let predecessor: ResolvedActiveOrcadSlot | null = null
  const result = await rollBackUnchangedOrcadActivation(slotOptions(options), {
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
      const baseDir = join(options.appRoot, 'orcad')
      const recorded = current.previousBase
      if (!recorded) {
        return { refusal: 'The record does not identify the base build this update replaced.' }
      }
      if (
        recorded.orcadVersion !== base.orcadVersion ||
        recorded.buildHash !== (await readRemoteOrcadBuildHash(options, baseDir))
      ) {
        return {
          refusal: `The base tarball is no longer the ${recorded.orcadVersion} build this update replaced.`
        }
      }
      // The launcher hash proves identity, not that the build can still run.
      const present = await Promise.all([
        ...ORCAD_TARBALL_CORE_ARTIFACTS.map((artifact) => isFile(join(baseDir, artifact))),
        pinnedNodeRuntime(options, baseDir).then((runtime) => runtime !== null)
      ])
      return present.every(Boolean)
        ? { runtimeDir: baseDir }
        : { refusal: 'The base tarball is missing a file or the pinned Node it needs to run.' }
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
  options: BootOptions
): Promise<SupervisedOrcadBoot> {
  const base = await readBaseTarballManifest(options.appRoot)
  if (base?.runtime !== 'node') {
    return { kind: 'base', reason: base ? 'standalone-bun' : 'not-node-tarball' }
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
      diagnostic:
        `The server's activation state could not be read, so nothing was started and no slot was chosen: ${errorMessage(error)} ` +
        'The record, slots and snapshots were left unchanged; repair or remove the record to recover.'
    }
  }
  if (!record.active) {
    return { kind: 'base', reason: 'no-active-slot' }
  }
  const activeApp = record.activeAppVersion
  // Only a provably newer manual tarball outranks a committed slot.
  if (
    activeApp &&
    isValidAppVersion(activeApp) &&
    isValidAppVersion(base.appVersion) &&
    compareAppVersions(activeApp, base.appVersion) < 0
  ) {
    options.log?.(
      `[serve] Base tarball ${base.appVersion} is newer than active slot ${activeApp}; booting the base tarball.`
    )
    return { kind: 'base', reason: 'newer-base' }
  }
  let missing = ''
  const slot = await resolveSlot(
    options,
    record.active,
    activeApp ?? base.appVersion,
    (what) => (missing = what)
  )
  return slot ? { kind: 'active', slot } : rollBackUnusableSlot(options, base, record, missing)
}

/** Updates are supervised on Linux x64/arm64 only; everything else boots as it always has. */
export function selectThisSupervisedOrcadBoot(
  appRoot: string,
  userDataPath: string,
  log: (line: string) => void = (line) => process.stderr.write(`${line}\n`)
): Promise<SupervisedOrcadBoot> {
  if (process.platform !== 'linux' || (process.arch !== 'x64' && process.arch !== 'arm64')) {
    return Promise.resolve({ kind: 'base', reason: 'not-node-tarball' })
  }
  return selectSupervisedOrcadBoot({
    appRoot,
    userDataPath,
    conn: createLocalOrcadHostTransport(),
    host: getRemoteHostPlatform(`linux-${process.arch}`),
    log
  })
}
