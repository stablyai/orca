import { randomUUID } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { ORCAD_SERVER_ENTRY_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import type { ServeOrcaAppArgs } from '../../../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import { orcadPendingActivationPath } from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { withOrcadActivationLock } from '../../../../main/managed-server/activation/orcad-activation-lock'
import { readOrcadActivationRecord } from '../../../../main/managed-server/activation/orcad-activation-record-store'
import { writeOrcadActivationTransaction } from '../../../../main/managed-server/activation/orcad-activation-transaction-store'
import {
  createOrcadActivationTransaction,
  withOrcadActivationIncumbentStopped,
  withOrcadActivationSnapshot
} from '../../../../main/managed-server/activation/orcad-activation-transaction-transitions'
import { orcadSnapshotDirName } from '../../../../main/managed-server/host-state/orcad-state-snapshot'
import type { OrcadHostTransport } from '../../../../main/managed-server/install/orcad-host-transport'
import { createLocalOrcadHostTransport } from '../../../../main/managed-server/install/orcad-local-host-transport'
import { ORCAD_INSTALL_MODEL } from '../../../../main/managed-server/install/remote-install-model'
import { computeRemoteInstallDir } from '../../../../main/managed-server/install/remote-versioned-install'
import {
  getRemoteHostPlatform,
  type RemoteHostPlatform
} from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { redactingSpawn, shouldRedactSupervisedStdout } from '../startup/serve-pairing-redaction'
import {
  buildOrcadServeProcessSpec,
  superviseRunningOrcadChild
} from '../startup/serve-orcad-launch'
import {
  configuredOrcadReadinessTimeoutMs,
  readPendingOrcadActivationIntent,
  spawnAndJudgeForegroundCandidate,
  stopChildAndWait,
  writeOrcadUpdateFailureNotice,
  type CandidateSupervisionHandoff
} from './serve-orcad-candidate-launch'
import {
  captureCutoverStateSnapshot,
  commitActivatedOrcadSlot,
  resolveSupervisedOrcadCutoverOutcome,
  rollbackRejectedOrcadCandidate,
  type SupervisedOrcadCutoverResult,
  type SupervisedOrcadUpdate
} from './serve-orcad-cutover-settlement'
import { resolveOrcadSlotNodeRuntime } from './serve-orcad-slot-selection'
import { serveSignalExitError } from '../startup/serve-signal-exit-diagnostic'

export { resolveSupervisedOrcadCutoverOutcome }
export type { SupervisedOrcadCutoverResult, SupervisedOrcadUpdate }

function localLinuxHost(): RemoteHostPlatform {
  return getRemoteHostPlatform(process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64')
}

export async function executeSupervisedOrcadCutover(options: {
  appRoot: string
  userDataPath: string
  args: ServeOrcaAppArgs
  baseEnv: NodeJS.ProcessEnv
  webClientRoot?: string
  speechRecognizerDir?: string
  exitCode: number
  childPid?: number | null
  isStopped: () => boolean
  conn?: OrcadHostTransport
  host?: RemoteHostPlatform
  spawnChild?: (spec: ProcessSpec) => ChildProcess
  readinessTimeoutMs?: number
  log?: (line: string) => void
}): Promise<SupervisedOrcadCutoverResult> {
  const intent = await readPendingOrcadActivationIntent(options.userDataPath)
  if (!intent) {
    return { kind: 'none' }
  }
  if (options.isStopped()) {
    await rm(orcadPendingActivationPath(options.userDataPath), { force: true }).catch(
      () => undefined
    )
    return { kind: 'interrupted' }
  }
  if (
    options.childPid !== undefined &&
    options.childPid !== null &&
    intent.incumbentPid !== options.childPid
  ) {
    await rm(orcadPendingActivationPath(options.userDataPath), { force: true }).catch(
      () => undefined
    )
    return { kind: 'none' }
  }
  if (options.exitCode !== 0) {
    await rm(orcadPendingActivationPath(options.userDataPath), { force: true }).catch(
      () => undefined
    )
    await writeOrcadUpdateFailureNotice(
      options.userDataPath,
      intent.candidateAppVersion,
      `Server exited unexpectedly with code ${options.exitCode} before update cutover.`
    )
    return { kind: 'none' }
  }

  const conn = options.conn ?? createLocalOrcadHostTransport()
  const host = options.host ?? localLinuxHost()
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`))
  const spawnChild =
    options.spawnChild ??
    (shouldRedactSupervisedStdout(options.args.supervise === true)
      ? redactingSpawn(spawnProcess)
      : spawnProcess)
  const slotOpts = {
    conn,
    host,
    remoteHome: options.userDataPath,
    userDataDir: options.userDataPath,
    nodePath: process.execPath,
    bindHost: '127.0.0.1',
    port: 0
  }

  const promoted: {
    current: {
      spec: ProcessSpec
      child: ChildProcess
      handoff: CandidateSupervisionHandoff
    } | null
  } = { current: null }
  const postCommitGc: { run: (() => Promise<void>) | null } = { run: null }
  let result: SupervisedOrcadCutoverResult
  try {
    result = await withOrcadActivationLock<SupervisedOrcadCutoverResult>(
      { conn, host, remoteHome: options.userDataPath },
      async (lock): Promise<SupervisedOrcadCutoverResult> => {
        const now = new Date()
        const recordBefore = await readOrcadActivationRecord(slotOpts)
        const candidateSlotDir = computeRemoteInstallDir(
          ORCAD_INSTALL_MODEL,
          options.userDataPath,
          intent.candidateVersion,
          'posix'
        )
        const runtimeInfo = await resolveOrcadSlotNodeRuntime(
          options.userDataPath,
          candidateSlotDir
        )
        if (!runtimeInfo) {
          await rm(orcadPendingActivationPath(options.userDataPath), { force: true }).catch(
            () => undefined
          )
          await writeOrcadUpdateFailureNotice(
            options.userDataPath,
            intent.candidateAppVersion,
            `Candidate slot ${intent.candidateVersion} is missing its pinned Node runtime.`
          )
          return { kind: 'rolled-back' }
        }

        let transaction = withOrcadActivationIncumbentStopped(
          createOrcadActivationTransaction({
            transactionId: randomUUID(),
            candidateVersion: intent.candidateVersion,
            appVersion: intent.candidateAppVersion,
            recordBefore,
            snapshotDirName: orcadSnapshotDirName(intent.candidateVersion, now.getTime()),
            now
          }),
          now
        )
        await writeOrcadActivationTransaction(slotOpts, transaction)
        lock.retainOnError()
        await rm(orcadPendingActivationPath(options.userDataPath), { force: true }).catch(
          () => undefined
        )

        const snap = await captureCutoverStateSnapshot({
          slotOpts,
          userDataPath: options.userDataPath,
          intent,
          recordBefore,
          snapshotDirName: transaction.snapshot.dirName,
          takenAt: now
        })
        if (!snap.ok) {
          await writeOrcadUpdateFailureNotice(
            options.userDataPath,
            intent.candidateAppVersion,
            snap.reason
          )
          lock.recovered()
          return { kind: 'rolled-back' }
        }
        transaction = withOrcadActivationSnapshot(transaction, snap.capture, new Date())
        await writeOrcadActivationTransaction(slotOpts, transaction)

        const candidateSpec = buildOrcadServeProcessSpec(
          {
            kind: 'orcad',
            runtime: runtimeInfo.runtime,
            entry: join(candidateSlotDir, ORCAD_SERVER_ENTRY_FILENAME),
            version: intent.candidateVersion
          },
          options.args,
          options.userDataPath,
          options.baseEnv,
          options.webClientRoot,
          options.speechRecognizerDir,
          undefined
        )
        log(
          `[serve] Starting candidate orcad ${intent.candidateAppVersion} (${intent.candidateVersion}).`
        )
        const judged = await spawnAndJudgeForegroundCandidate({
          spec: candidateSpec,
          spawnChild,
          expected: { buildHash: intent.buildHash, fullVersion: intent.candidateVersion },
          timeoutMs: options.readinessTimeoutMs ?? configuredOrcadReadinessTimeoutMs(),
          isStopped: options.isStopped
        })
        if (judged.outcome === 'interrupted') {
          lock.retain()
          return { kind: 'interrupted' }
        }
        if (judged.outcome === 'activated') {
          try {
            postCommitGc.run = await commitActivatedOrcadSlot({
              slotOpts,
              userDataPath: options.userDataPath,
              candidateSlotDir,
              intent,
              recordBefore,
              snapshotRecord: snap.snapshotRecord,
              transaction,
              readiness: judged.readiness,
              log
            })
          } catch (error) {
            await stopChildAndWait(judged.child).catch(() => undefined)
            judged.handoff.release()
            throw error
          }
          promoted.current = { spec: candidateSpec, child: judged.child, handoff: judged.handoff }
          return { kind: 'activated', runChild: () => Promise.resolve(0) }
        }
        return rollbackRejectedOrcadCandidate({
          slotOpts,
          appRoot: options.appRoot,
          userDataPath: options.userDataPath,
          intent,
          recordBefore,
          transaction,
          reason: judged.reason,
          lock,
          log
        })
      },
      async () => {
        const reason = 'Activation lock is held by another update process.'
        log(`[serve] ${reason}`)
        return { kind: 'fenced', reason }
      }
    )
  } catch (error) {
    if (promoted.current) {
      await stopChildAndWait(promoted.current.child).catch(() => undefined)
      promoted.current.handoff.release()
      promoted.current = null
    }
    throw error
  }
  if (postCommitGc.run) {
    void postCommitGc.run()
  }
  if (result.kind === 'activated' && promoted.current) {
    const { spec, child, handoff } = promoted.current
    if (options.isStopped()) {
      await stopChildAndWait(child).catch(() => undefined)
      handoff.release()
      return { kind: 'interrupted' }
    }
    const earlyExit = handoff.getObservedExit()
    if (earlyExit) {
      handoff.release()
      return {
        kind: 'activated',
        runChild: () =>
          earlyExit.signal && earlyExit.code === null
            ? Promise.reject(serveSignalExitError(earlyExit.signal))
            : Promise.resolve(earlyExit.code ?? 1)
      }
    }
    return {
      kind: 'activated',
      runChild: () => {
        const wait = superviseRunningOrcadChild(spec, child, spawnChild)
        handoff.release()
        return wait
      }
    }
  }
  return result
}
