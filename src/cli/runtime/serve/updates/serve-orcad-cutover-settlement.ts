import { readFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { errorMessage } from '../../../../shared/errors/error-message'
import { ORCAD_NODE_RUNTIME_MARKER_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  ORCAD_REMOTE_DIRNAME,
  type OrcadPendingActivationIntent
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import type { OrcadActivationLockControl } from '../../../../main/managed-server/activation/orcad-activation-lock'
import {
  withActivatedVersion,
  type OrcadActivationRecord,
  type OrcadStateSnapshot
} from '../../../../main/managed-server/activation/orcad-activation-record'
import { writeOrcadActivationRecord } from '../../../../main/managed-server/activation/orcad-activation-record-store'
import type { OrcadActivateTransaction } from '../../../../main/managed-server/activation/orcad-activation-transaction'
import { writeOrcadActivationTransaction } from '../../../../main/managed-server/activation/orcad-activation-transaction-store'
import { withOrcadActivationCandidateReady } from '../../../../main/managed-server/activation/orcad-activation-transaction-transitions'
import { orcadSnapshotsRoot } from '../../../../main/managed-server/host-state/orcad-snapshot-room'
import { execOrcadStateMutationOr } from '../../../../main/managed-server/host-state/orcad-state-mutation-exec'
import {
  captureOrcadStateSnapshotCommand,
  parseOrcadSnapshotCapture
} from '../../../../main/managed-server/host-state/orcad-state-snapshot'
import { orcadSnapshotFailureReason } from '../../../../main/managed-server/host-state/orcad-state-snapshot-space'
import { orcadRemoteBaseDir } from '../../../../main/managed-server/install/orcad-remote-windows-node'
import {
  orcadSnapshotPath,
  recoverOrcadIncumbent
} from '../../../../main/managed-server/activation/orcad-incumbent-recovery'
import {
  resolveOrcadSlotIdentity,
  type OrcadSlotOptions
} from '../../../../main/managed-server/activation/orcad-recovery-slot'
import { gcOldOrcadVersions } from '../../../../main/managed-server/install/orcad-remote-gc'
import { gcRemoteNodeRuntimeStore } from '../../../../main/managed-server/install/remote-node-runtime-store-gc'
import {
  ORCAD_INSTALL_MODEL,
  remoteInstallVersionDirRegex
} from '../../../../main/managed-server/install/remote-install-model'
import { computeRemoteInstallDir } from '../../../../main/managed-server/install/remote-versioned-install'
import type { ServeReadiness } from '../../../../main/server/serve-readiness'
import {
  clearOrcadUpdateFailureNotice,
  writeOrcadUpdateFailureNotice
} from './serve-orcad-candidate-launch'
import { readBaseTarballVersion, resolveBaseTarballIncumbent } from './serve-orcad-slot-selection'

function liveDaemonVersionFromReadiness(
  readiness: ServeReadiness,
  userDataPath: string
): string | null {
  const entryPath = readiness.health?.terminalDaemon.entryPath
  if (!entryPath) {
    return null
  }
  const remoteRoot = resolve(join(userDataPath, ORCAD_REMOTE_DIRNAME))
  const dir = dirname(resolve(entryPath))
  if (dirname(dir) !== remoteRoot) {
    return null
  }
  const match = remoteInstallVersionDirRegex(ORCAD_INSTALL_MODEL).exec(basename(dir))
  return match?.[1] ?? null
}

async function readRuntimePins(
  userDataPath: string,
  versions: readonly (string | null | undefined)[]
): Promise<string[]> {
  const pins = new Set<string>()
  for (const version of versions) {
    if (!version) {
      continue
    }
    const slotDir = computeRemoteInstallDir(ORCAD_INSTALL_MODEL, userDataPath, version, 'posix')
    try {
      const sha = (await readFile(join(slotDir, ORCAD_NODE_RUNTIME_MARKER_FILENAME), 'utf8')).trim()
      if (/^[a-f0-9]{64}$/.test(sha)) {
        pins.add(sha)
      }
    } catch {
      // Missing slot or marker contributes no pin.
    }
  }
  return [...pins]
}

export async function captureCutoverStateSnapshot(options: {
  slotOpts: OrcadSlotOptions
  userDataPath: string
  intent: OrcadPendingActivationIntent
  recordBefore: OrcadActivationRecord
  snapshotDirName: string
  takenAt: Date
}): Promise<
  | { ok: true; capture: 'captured' | 'empty'; snapshotRecord: OrcadStateSnapshot | null }
  | { ok: false; reason: string }
> {
  const snapshotDir = orcadSnapshotPath(options.slotOpts, options.snapshotDirName)
  const captureOutput = await execOrcadStateMutationOr(
    options.slotOpts,
    captureOrcadStateSnapshotCommand(
      options.slotOpts.host,
      options.userDataPath,
      snapshotDir,
      orcadRemoteBaseDir(options.slotOpts.host, options.userDataPath),
      {
        snapshotsRoot: orcadSnapshotsRoot(options.slotOpts),
        keep: [
          options.snapshotDirName,
          ...(options.recordBefore.snapshot ? [options.recordBefore.snapshot.dirName] : [])
        ]
      }
    ),
    'FAILED'
  )
  const capture = parseOrcadSnapshotCapture(captureOutput)
  if (capture === 'failed') {
    const detail = orcadSnapshotFailureReason(captureOutput)
    return {
      ok: false,
      reason: `Could not snapshot profile state before activating ${options.intent.candidateAppVersion}${detail ? `: ${detail}` : ''}.`
    }
  }
  const snapshotRecord: OrcadStateSnapshot | null =
    capture === 'captured'
      ? {
          dirName: options.snapshotDirName,
          takenBeforeVersion: options.intent.candidateVersion,
          readableByVersion: options.recordBefore.active,
          takenAt: options.takenAt.toISOString()
        }
      : null
  return { ok: true, capture, snapshotRecord }
}

function createPostCutoverGc(options: {
  slotOpts: OrcadSlotOptions
  userDataPath: string
  currentDirAbsPath: string
  record: OrcadActivationRecord
  liveDaemonVersion?: string | null
  nodeRuntimePins: readonly string[]
  label: string
  log: (line: string) => void
}): () => Promise<void> {
  return async () => {
    try {
      await gcOldOrcadVersions({
        conn: options.slotOpts.conn,
        host: options.slotOpts.host,
        remoteHome: options.userDataPath,
        currentDirAbsPath: options.currentDirAbsPath,
        record: options.record,
        liveDaemonVersion: options.liveDaemonVersion,
        nodeRuntimePins: options.nodeRuntimePins,
        removeIncomplete: true
      })
      if (options.nodeRuntimePins.length === 0) {
        await gcRemoteNodeRuntimeStore(
          options.slotOpts.conn,
          options.slotOpts.host,
          options.userDataPath,
          { currentPins: [] }
        )
      }
    } catch (error: unknown) {
      options.log(`[serve] ${options.label} skipped: ${errorMessage(error)}`)
    }
  }
}

export async function commitActivatedOrcadSlot(options: {
  slotOpts: OrcadSlotOptions
  userDataPath: string
  candidateSlotDir: string
  intent: OrcadPendingActivationIntent
  recordBefore: OrcadActivationRecord
  snapshotRecord: OrcadStateSnapshot | null
  transaction: OrcadActivateTransaction
  readiness: ServeReadiness
  log: (line: string) => void
}): Promise<() => Promise<void>> {
  const recordAfter = withActivatedVersion(
    options.recordBefore,
    options.intent.candidateVersion,
    options.snapshotRecord,
    new Date(),
    options.intent.candidateAppVersion
  )
  const readyTx = withOrcadActivationCandidateReady(options.transaction, recordAfter, new Date())
  await writeOrcadActivationTransaction(options.slotOpts, readyTx)
  await writeOrcadActivationRecord(options.slotOpts, recordAfter)
  await clearOrcadUpdateFailureNotice(options.userDataPath)
  const liveDaemonVersion = liveDaemonVersionFromReadiness(options.readiness, options.userDataPath)
  const nodeRuntimePins = await readRuntimePins(options.userDataPath, [
    recordAfter.active,
    recordAfter.previous,
    liveDaemonVersion
  ])
  options.log(
    `[serve] Activated orcad ${options.intent.candidateAppVersion} (${options.intent.candidateVersion}).`
  )
  // Run after withOrcadActivationLock releases the fence so GC sees no active transaction.
  return createPostCutoverGc({
    slotOpts: options.slotOpts,
    userDataPath: options.userDataPath,
    currentDirAbsPath: options.candidateSlotDir,
    record: recordAfter,
    liveDaemonVersion,
    nodeRuntimePins,
    label: 'Post-update GC',
    log: options.log
  })
}

export async function rollbackRejectedOrcadCandidate(options: {
  slotOpts: OrcadSlotOptions
  appRoot: string
  userDataPath: string
  intent: OrcadPendingActivationIntent
  recordBefore: OrcadActivationRecord
  transaction: OrcadActivateTransaction
  reason: string
  lock: OrcadActivationLockControl
  log: (line: string) => void
  onPostUnlockGc?: (run: () => Promise<void>) => void
}): Promise<{ kind: 'rolled-back' } | { kind: 'fenced'; reason: string }> {
  options.log(
    `[serve] Candidate orcad ${options.intent.candidateAppVersion} rejected: ${options.reason}`
  )
  const baseVersion = await readBaseTarballVersion(options.appRoot)
  const incumbent = options.recordBefore.active
    ? await resolveOrcadSlotIdentity(options.slotOpts, options.recordBefore.active)
    : baseVersion
      ? await resolveBaseTarballIncumbent(
          options.appRoot,
          baseVersion,
          options.slotOpts.conn,
          options.slotOpts.host
        )
      : null
  const recovery = await recoverOrcadIncumbent(
    { ...options.slotOpts, skipIncumbentLaunch: true },
    {
      transactionStartedAt: options.transaction.startedAt,
      launchedVersion: options.intent.candidateVersion,
      incumbent,
      restoreState: options.transaction.snapshot,
      slotsProvenExited: true
    }
  )
  if (recovery.outcome === 'restored') {
    options.lock.recovered()
    await writeOrcadUpdateFailureNotice(
      options.userDataPath,
      options.intent.candidateAppVersion,
      `Update to ${options.intent.candidateAppVersion} failed health check and was rolled back: ${options.reason}`
    )
    const nodeRuntimePins = await readRuntimePins(options.userDataPath, [
      options.recordBefore.active,
      options.recordBefore.previous
    ])
    const currentDirAbsPath = options.recordBefore.active
      ? computeRemoteInstallDir(
          ORCAD_INSTALL_MODEL,
          options.userDataPath,
          options.recordBefore.active,
          'posix'
        )
      : join(options.appRoot, 'orcad')
    // Retire the rejected candidate slot and unreferenced runtime once the activation fence releases.
    options.onPostUnlockGc?.(
      createPostCutoverGc({
        slotOpts: options.slotOpts,
        userDataPath: options.userDataPath,
        currentDirAbsPath,
        record: options.recordBefore,
        nodeRuntimePins,
        label: 'Post-rollback GC',
        log: options.log
      })
    )
    options.log(`[serve] Rolled back to ${options.intent.fromVersion}; restarting previous build.`)
    return { kind: 'rolled-back' }
  }
  options.lock.retain()
  await writeOrcadUpdateFailureNotice(
    options.userDataPath,
    options.intent.candidateAppVersion,
    recovery.reason
  )
  options.log(`[serve] Rollback refused (${recovery.code}): ${recovery.reason}`)
  return { kind: 'fenced', reason: recovery.reason }
}
