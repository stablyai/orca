/** Which build a supervised server returns to when an update it committed keeps crashing. */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { cp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { ORCAD_INSTALL_COMPLETE_FILENAME } from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import type { OrcadPendingActivationIntent } from '#shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import type { OrcadActivationRecord } from '../../../../main/managed-server/activation/orcad-activation-record'
import {
  computeRemoteInstallDir,
  ORCAD_INSTALL_MODEL,
  readOrcadActivationRecordStrict,
  readRemoteOrcadBuildHash
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import {
  resolveSupervisedOrcadSlot,
  type SupervisedOrcadBootOptions
} from './serve-orcad-slot-resolution'
import { baseOutranksActiveSlot } from './serve-orcad-slot-selection'
import { readSupervisedOrcadBase, type SupervisedOrcadBase } from './serve-orcad-supervised-base'
import { isGoingBack } from './serve-orcad-pending-intent'
import { resolveOrcadSlotRuntime } from './serve-orcad-pinned-runtime'

/** A build that served this long did not break because of the update to it. */
const GO_BACK_WINDOW_MS = 7 * 24 * 60 * 60_000

type OrcadGoBack =
  | { kind: 'request'; intent: OrcadPendingActivationIntent }
  /** The server was not updated recently, so no earlier build would do better. */
  | { kind: 'not-an-update' }
  | { kind: 'refused'; reason: string }

/** The same request an update makes, for the build the failing one replaced, installed as a slot. */
export async function requestOrcadGoBack(
  options: SupervisedOrcadBootOptions,
  now = Date.now()
): Promise<OrcadGoBack> {
  const target = { conn: options.conn, host: options.host, remoteHome: options.userDataPath }
  const record = await readOrcadActivationRecordStrict(target)
  const base = await readSupervisedOrcadBase(options.appRoot, options.userDataPath)
  const fromVersion = record.activeAppVersion
  if (
    !base ||
    !record.active ||
    !fromVersion ||
    !record.activatedAt ||
    now - Date.parse(record.activatedAt) > GO_BACK_WINDOW_MS ||
    baseOutranksActiveSlot(base, record) ||
    !isGoingBack(record.previous ? record.previousAppVersion : base.appVersion, fromVersion)
  ) {
    return { kind: 'not-an-update' }
  }
  const before = await predecessorSlot(options, record, base)
  if ('reason' in before) {
    return { kind: 'refused', reason: before.reason }
  }
  return {
    kind: 'request',
    intent: {
      schemaVersion: 1,
      candidateVersion: before.version,
      candidateAppVersion: before.appVersion,
      buildHash: await readRemoteOrcadBuildHash(target, before.slotDir),
      fromVersion,
      requestedAt: new Date(now).toISOString(),
      incumbentPid: process.pid,
      goingBack: true
    }
  }
}

type Predecessor = { version: string; appVersion: string; slotDir: string }

async function predecessorSlot(
  options: SupervisedOrcadBootOptions,
  record: OrcadActivationRecord,
  base: SupervisedOrcadBase
): Promise<Predecessor | { reason: string }> {
  if (record.previous) {
    let lacks = ''
    const slot = record.previousAppVersion
      ? await resolveSupervisedOrcadSlot(
          options,
          record.previous,
          record.previousAppVersion,
          (what) => (lacks = what)
        )
      : null
    return (
      slot ?? {
        reason: `the previous build ${record.previous} is missing ${lacks || 'its version'}.`
      }
    )
  }
  const { orcadVersion, dir } = await base.build()
  if (
    record.previousBase?.orcadVersion !== orcadVersion ||
    record.previousBase.buildHash !== (await readRemoteOrcadBuildHash(options, dir))
  ) {
    return { reason: 'the installed Orca is no longer the build this update replaced.' }
  }
  return installBaseAsSlot(options, { orcadVersion, dir, appVersion: base.appVersion })
}

/** A switch commits a slot by name, so the installed build is copied into one. Its own files stay untouched. */
async function installBaseAsSlot(
  options: SupervisedOrcadBootOptions,
  base: { orcadVersion: string; dir: string; appVersion: string }
): Promise<Predecessor | { reason: string }> {
  const { orcadVersion: version, appVersion, dir } = base
  const resolve = (): ReturnType<typeof resolveSupervisedOrcadSlot> =>
    resolveSupervisedOrcadSlot(options, version, appVersion, () => {})
  const installed = await resolve()
  if (installed) {
    return installed
  }
  const slotDir = computeRemoteInstallDir(ORCAD_INSTALL_MODEL, options.userDataPath, version)
  const runtime = await resolveOrcadSlotRuntime(options, dir)
  if (!runtime) {
    return { reason: 'the installed Orca is missing the runtime it needs.' }
  }
  const staged = `${slotDir}.${randomUUID()}.tmp`
  try {
    if (runtime.nodeSha256) {
      await installNodeBeside(dirname(dir), dirname(slotDir), runtime.nodeSha256)
    }
    await cp(dir, staged, { recursive: true, verbatimSymlinks: true })
    await writeFile(join(staged, ORCAD_INSTALL_COMPLETE_FILENAME), '')
    // Whatever is there was not usable.
    await rm(slotDir, { recursive: true, force: true })
    await rename(staged, slotDir)
  } finally {
    await rm(staged, { recursive: true, force: true })
  }
  return (await resolve()) ?? { reason: 'the installed Orca could not be copied.' }
}

/** Both layouts keep a build's Node beside it, under the same name; other slots there may use it too. */
async function installNodeBeside(from: string, to: string, sha256: string): Promise<void> {
  const name = join('runtimes', `node-${sha256}`)
  const installed = join(to, name)
  if ((await sha256File(join(installed, 'bin', 'node'))) === sha256) {
    return
  }
  const staged = `${installed}.${randomUUID()}.tmp`
  try {
    await cp(join(from, name), staged, { recursive: true, verbatimSymlinks: true })
    // Only a copy that was cut off, or damaged, is ever here.
    await rm(installed, { recursive: true, force: true })
    await rename(staged, installed)
  } finally {
    await rm(staged, { recursive: true, force: true })
  }
}

async function sha256File(path: string): Promise<string | null> {
  try {
    const hash = createHash('sha256')
    await pipeline(createReadStream(path), hash)
    return hash.digest('hex')
  } catch {
    return null
  }
}
