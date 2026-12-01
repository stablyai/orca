import { randomUUID } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { ORCAD_SERVER_ENTRY_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import type { ServeOrcaAppArgs } from '../../../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import { orcadPendingActivationPath } from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { findBundledWebClientRoot } from '../../../../shared/web-client/bundled-web-client-root'
import { withOrcadActivationLock } from '../../../../main/managed-server/activation/orcad-activation-lock'
import { readOrcadActivationRecord } from '../../../../main/managed-server/activation/orcad-activation-record-store'
import { writeOrcadActivationTransaction } from '../../../../main/managed-server/activation/orcad-activation-transaction-store'
import {
  createOrcadActivationTransaction,
  withOrcadActivationIncumbentStopped,
  withOrcadActivationSnapshot
} from '../../../../main/managed-server/activation/orcad-activation-transaction-transitions'
import {
  initOrcadHeldFenceTokenFile,
  ORCAD_HELD_FENCE_TOKENS_FILE_NAME
} from '../../../../main/managed-server/activation/orcad-held-fence-tokens'
import { orcadSnapshotDirName } from '../../../../main/managed-server/host-state/orcad-state-snapshot'
import type { OrcadHostTransport } from '../../../../main/managed-server/install/orcad-host-transport'
import { createLocalOrcadHostTransport } from '../../../../main/managed-server/install/orcad-local-host-transport'
import { ORCAD_INSTALL_MODEL } from '../../../../main/managed-server/install/remote-install-model'
import { computeRemoteInstallDir } from '../../../../main/managed-server/install/remote-versioned-install'
import {
  getRemoteHostPlatform,
  type RemoteHostPlatform
} from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { findAppSpeechRecognizerDir } from '../../app-launch/serve-speech-recognizer'
import { stripElectronRunAsNode } from '../../orca-app-executable'
import { redactingSpawn, shouldRedactSupervisedStdout } from '../startup/serve-pairing-redaction'
import {
  buildOrcadServeProcessSpec,
  superviseRunningOrcadChild
} from '../startup/serve-orcad-launch'
import {
  configuredOrcadReadinessTimeoutMs,
  readPendingOrcadActivationIntent,
  spawnAndJudgeForegroundCandidate,
  writeOrcadUpdateFailureNotice
} from './serve-orcad-candidate-launch'
import {
  captureCutoverStateSnapshot,
  commitActivatedOrcadSlot,
  resolveSupervisedOrcadCutoverOutcome,
  rollbackRejectedOrcadCandidate,
  type SupervisedOrcadCutoverResult,
  type SupervisedOrcadUpdate
} from './serve-orcad-cutover-settlement'

export { resolveSupervisedOrcadCutoverOutcome }
export type { SupervisedOrcadCutoverResult, SupervisedOrcadUpdate }
import {
  recoverInterruptedSupervisorActivation,
  reexecSupervisorForActiveSlot,
  resolveOrcadSlotNodeRuntime,
  resolveSupervisedOrcadSlot
} from './serve-orcad-slot-selection'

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
    return { kind: 'interrupted' }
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

  const postCommitGc: { run: (() => Promise<void>) | null } = { run: null }
  const result = await withOrcadActivationLock<SupervisedOrcadCutoverResult>(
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
      const runtimeInfo = await resolveOrcadSlotNodeRuntime(options.userDataPath, candidateSlotDir)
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
        return {
          kind: 'activated',
          runChild: () => superviseRunningOrcadChild(candidateSpec, judged.child, spawnChild)
        }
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
  if (postCommitGc.run) {
    void postCommitGc.run()
  }
  return result
}

export function createSupervisedOrcadUpdate(options: {
  appRoot: string
  userDataPath: string
  args: ServeOrcaAppArgs
}): SupervisedOrcadUpdate | null {
  if (process.platform !== 'linux' || (process.arch !== 'x64' && process.arch !== 'arm64')) {
    return null
  }
  initOrcadHeldFenceTokenFile(join(options.userDataPath, ORCAD_HELD_FENCE_TOKENS_FILE_NAME))
  const conn = createLocalOrcadHostTransport()
  const host = localLinuxHost()
  const baseEnv = stripElectronRunAsNode(process.env)
  const webClientRoot = findBundledWebClientRoot(options.appRoot)
  const speechRecognizerDir = findAppSpeechRecognizerDir(options.appRoot)
  const log = (line: string): void => {
    process.stderr.write(`${line}\n`)
  }
  return {
    prepareStart: async (isStopped) => {
      const recovery = await recoverInterruptedSupervisorActivation({
        appRoot: options.appRoot,
        userDataPath: options.userDataPath,
        conn,
        host,
        log
      })
      if (recovery === 'fenced' || isStopped()) {
        return recovery
      }
      const activeSlot = await resolveSupervisedOrcadSlot({
        appRoot: options.appRoot,
        userDataPath: options.userDataPath,
        conn,
        host,
        log
      })
      if (activeSlot && !isStopped()) {
        await reexecSupervisorForActiveSlot({ activeSlot, baseAppRoot: options.appRoot, log })
      }
      return 'ready'
    },
    handlePendingActivation: (exitCode, isStopped) =>
      executeSupervisedOrcadCutover({
        ...options,
        baseEnv,
        webClientRoot,
        speechRecognizerDir,
        exitCode,
        isStopped,
        conn,
        host,
        log
      })
  }
}
