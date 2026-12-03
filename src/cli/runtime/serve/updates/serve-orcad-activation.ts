/** Cuts a supervised server over to a staged build under the activation journal, so any interruption ends on one proven slot. */
import { randomUUID } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { errorMessage } from '../../../../shared/errors/error-message'
import { ORCAD_LAUNCHER_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_STARTUP_READINESS_TIMEOUT_MS } from '../../../../shared/remote-runtime/orcad-distribution/orcad-profile-preflight'
import type { ServeOrcaAppArgs } from '../../../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import type { OrcadBaseIdentity } from '../../../../main/managed-server/activation/orcad-activation-record'
import type { OrcadSlotIdentity } from '../../../../main/managed-server/activation/orcad-recovery-slot'
import type { OrcadHostTransport } from '../../../../main/managed-server/install/orcad-host-transport'
import {
  captureOrcadActivationSnapshot,
  computeRemoteInstallDir,
  createOrcadActivationTransaction,
  ORCAD_INSTALL_MODEL,
  orcadSnapshotDirName,
  readOrcadActivationRecordStrict,
  readOrcadCandidateProcess,
  readRemoteOrcadBuildHash,
  resolveOrcadActivationReadinessTimeout,
  resolveOrcadSlotIdentity,
  withOrcadActivationCandidateProcess,
  withOrcadActivationIncumbentStopped,
  withOrcadActivationLock,
  withOrcadActivationSnapshot,
  writeOrcadActivationTransaction
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { orcadServeProcessSpec } from '../startup/serve-orcad-launch'
import { supervisedStopSignal } from '../supervision/serve-supervised-stop'
import {
  launchForegroundCandidate,
  type CandidateSupervisionHandoff
} from './serve-orcad-candidate-launch'
import {
  commitActivatedOrcadSlot,
  orcadSettlementMaintenance,
  settleUnactivatedOrcadCandidate,
  type OrcadSettlementMaintenance
} from './serve-orcad-cutover-settlement'
import {
  claimPendingOrcadActivationIntent,
  consumePendingOrcadActivationIntent,
  refusePendingOrcadActivationIntent,
  type ServeChildExit
} from './serve-orcad-pending-intent'
import { pinnedNodeRuntime } from './serve-orcad-pinned-runtime'
import { readBaseTarballManifest } from './serve-orcad-slot-selection'
import {
  rememberSupervisorFenceTokens,
  reserveSupervisedProfileState,
  supervisedOrcadSlotOptions
} from './serve-orcad-recovery-options'

/** A committed candidate that is still running, for ordinary supervision to adopt. */
export type RunningOrcadCandidate = {
  spec: ProcessSpec
  child: ChildProcess
  handoff: CandidateSupervisionHandoff
}

export type SupervisedOrcadCutoverResult =
  | { kind: 'none' }
  /** `running` is null when the child ended during the commit: boot the committed slot. */
  | {
      kind: 'activated'
      running: RunningOrcadCandidate | null
      maintenance: OrcadSettlementMaintenance
    }
  /** State is proven as the incumbent left it: start the incumbent again. */
  | { kind: 'rolled-back'; maintenance: OrcadSettlementMaintenance | null }
  | { kind: 'interrupted' }
  /** Fence, journal and snapshot are retained; nothing may be started against this profile. */
  | { kind: 'fenced'; reason: string }
  /** The journal decides at the next boot selection. */
  | { kind: 'unresolved'; reason: string }

export async function executeSupervisedOrcadCutover(options: {
  appRoot: string
  userDataPath: string
  args: ServeOrcaAppArgs
  baseEnv: NodeJS.ProcessEnv
  webClientRoot?: string
  speechRecognizerDir?: string
  /** How the server that may have requested the cutover ended. */
  exit: ServeChildExit
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  spawnChild: (spec: ProcessSpec) => ChildProcess
  readinessTimeoutMs?: number
  log?: (line: string) => void
}): Promise<SupervisedOrcadCutoverResult> {
  const { userDataPath } = options
  const isStopped = (): boolean => supervisedStopSignal().aborted
  const claimed = await claimPendingOrcadActivationIntent({
    userDataPath,
    exit: options.exit,
    isStopped
  })
  if (claimed.kind !== 'intent') {
    return claimed
  }
  const { intent } = claimed
  const { candidateVersion } = intent
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`))
  const slotOpts = supervisedOrcadSlotOptions(options)
  rememberSupervisorFenceTokens(userDataPath)

  let running: RunningOrcadCandidate | null = null
  let maintenance: OrcadSettlementMaintenance | null = null
  let reservation: ReturnType<typeof reserveSupervisedProfileState> | undefined
  const unreserve = (): void => void reservation?.release()
  const activated = (): SupervisedOrcadCutoverResult => ({
    kind: 'activated',
    running,
    maintenance: maintenance ?? { transactionId: '', settled: 'activated', candidateVersion }
  })
  try {
    return await withOrcadActivationLock<SupervisedOrcadCutoverResult>(
      slotOpts,
      async (lock) => {
        const refuse = async (why: string): Promise<SupervisedOrcadCutoverResult> => {
          await refusePendingOrcadActivationIntent(userDataPath, intent, why)
          return { kind: 'rolled-back', maintenance: null }
        }
        const recordBefore = await readOrcadActivationRecordStrict(slotOpts)
        const candidateDir = computeRemoteInstallDir(
          ORCAD_INSTALL_MODEL,
          userDataPath,
          candidateVersion
        )
        const runtime = await pinnedNodeRuntime(options, candidateDir)
        if (!runtime) {
          return refuse(`candidate slot ${candidateVersion} is missing its pinned Node runtime.`)
        }
        // Without a provable way back the incumbent is restarted rather than replaced.
        let incumbent: OrcadSlotIdentity
        let previousBase: OrcadBaseIdentity | undefined
        try {
          const base = recordBefore.active ? null : await readBaseTarballManifest(options.appRoot)
          // A newer base tarball can serve under an older record; that record's slot is not the build to return to.
          const recorded = recordBefore.active ? recordBefore.activeAppVersion : base?.appVersion
          if (recorded !== intent.fromVersion) {
            throw new Error(
              `server ${intent.fromVersion} asked for the update, but the profile records ${recorded ?? 'no build'}.`
            )
          }
          if (recordBefore.active) {
            incumbent = await resolveOrcadSlotIdentity(slotOpts, recordBefore.active)
          } else {
            if (base?.runtime !== 'node') {
              throw new Error('the base tarball is not a Node build.')
            }
            const remoteDir = join(options.appRoot, 'orcad')
            const buildHash = await readRemoteOrcadBuildHash(slotOpts, remoteDir)
            incumbent = { version: base.orcadVersion, remoteDir, buildHash }
            previousBase = { orcadVersion: base.orcadVersion, buildHash }
          }
        } catch (error) {
          return refuse(`the build to return to could not be identified: ${errorMessage(error)}`)
        }

        const startedAt = new Date()
        let transaction = withOrcadActivationIncumbentStopped(
          createOrcadActivationTransaction({
            transactionId: randomUUID(),
            candidateVersion,
            appVersion: intent.candidateAppVersion,
            recordBefore,
            snapshotDirName: orcadSnapshotDirName(candidateVersion, startedAt.getTime()),
            now: startedAt
          }),
          startedAt
        )
        maintenance = orcadSettlementMaintenance(transaction, 'activated')
        // One write at a time, and settlement waits for the last: a late write must not outlive the fence.
        let journaling = Promise.resolve()
        const journal = (next: typeof transaction): Promise<void> => {
          transaction = next
          journaling = journaling.then(() => writeOrcadActivationTransaction(slotOpts, next))
          return journaling
        }
        await journal(transaction)
        lock.retainOnError()
        await consumePendingOrcadActivationIntent(userDataPath)

        // The identity write of a candidate that already ended must land before settlement drains the journal.
        let arming: Promise<void> | undefined
        const settle = async (
          why: string,
          launched: boolean,
          restoredResult: SupervisedOrcadCutoverResult
        ): Promise<SupervisedOrcadCutoverResult> => {
          await arming?.catch(() => undefined)
          await journaling.catch(() => undefined)
          unreserve()
          const settled = await settleUnactivatedOrcadCandidate({
            slotOpts,
            userDataPath,
            intent,
            transaction,
            incumbent,
            launched,
            lock,
            why
          })
          log(`[serve] Server update to ${intent.candidateAppVersion} was not applied: ${why}`)
          return settled.restored ? restoredResult : { kind: 'fenced', reason: settled.reason }
        }
        const rolledBack: SupervisedOrcadCutoverResult = {
          kind: 'rolled-back',
          maintenance: orcadSettlementMaintenance(transaction, 'rolled-back')
        }

        // No other server is admitted from the snapshot until the candidate holds the profile lock.
        try {
          reservation = reserveSupervisedProfileState(userDataPath)
        } catch (error) {
          return settle(`the profile is in use: ${errorMessage(error)}`, false, rolledBack)
        }
        const captured = await captureOrcadActivationSnapshot(slotOpts, transaction, recordBefore)
        if (captured.state === 'failed') {
          const detail = captured.reason ? `: ${captured.reason}` : ''
          return settle(`profile state could not be snapshotted${detail}.`, false, rolledBack)
        }
        await journal(withOrcadActivationSnapshot(transaction, captured.state, new Date()))

        const spec = orcadServeProcessSpec(
          {
            kind: 'orcad',
            runtime: runtime.runtime,
            // The launcher checks the server entry against its embedded digest, so the build hash the
            // candidate reports also vouches for the server bytes it loaded.
            entry: join(candidateDir, ORCAD_LAUNCHER_FILENAME),
            version: candidateVersion
          },
          options.args,
          userDataPath,
          options.baseEnv,
          options.webClientRoot,
          options.speechRecognizerDir,
          undefined,
          { candidateTransactionId: transaction.transactionId }
        )
        log(
          `[serve] Starting candidate server ${intent.candidateAppVersion} (${candidateVersion}).`
        )
        let commit: Promise<void> | undefined
        const judged = await launchForegroundCandidate({
          spec,
          transactionId: transaction.transactionId,
          spawnChild: options.spawnChild,
          expected: { buildHash: intent.buildHash, fullVersion: candidateVersion },
          timeoutMs: resolveOrcadActivationReadinessTimeout(
            options.readinessTimeoutMs,
            ORCAD_STARTUP_READINESS_TIMEOUT_MS
          ),
          // Journaled before the child may take the profile, so recovery can stop exactly this process.
          beforeArm: (child) =>
            (arming = (async () => {
              const candidateProcess =
                child.pid === undefined ? null : await readOrcadCandidateProcess(child.pid)
              if (!candidateProcess) {
                throw new Error('the candidate process could not be identified.')
              }
              await journal(
                withOrcadActivationCandidateProcess(transaction, candidateProcess, new Date())
              )
              reservation?.releaseOnceOwnedBy(candidateProcess)
            })()),
          commit: () =>
            (commit = journaling.then(() =>
              commitActivatedOrcadSlot({
                slotOpts,
                userDataPath,
                intent,
                recordBefore,
                snapshot: captured.snapshot,
                transaction,
                previousBase
              })
            ))
        })
        if (judged.outcome === 'activated') {
          running = { spec, child: judged.child, handoff: judged.handoff }
          log(`[serve] Activated server ${intent.candidateAppVersion} (${candidateVersion}).`)
          return activated()
        }
        if (commit) {
          // Once a commit write began, only the journal can say which slot owns the profile.
          const committed = await commit.then(
            () => true,
            () => false
          )
          if (committed) {
            return isStopped() ? { kind: 'interrupted' } : activated()
          }
          lock.retain()
          return {
            kind: 'unresolved',
            reason: `The commit of server ${candidateVersion} did not finish; the activation journal decides at the next start.`
          }
        }
        return judged.outcome === 'rejected'
          ? settle(judged.reason, true, rolledBack)
          : settle('the server was stopped during the cutover.', true, { kind: 'interrupted' })
      },
      () => ({ kind: 'unresolved', reason: 'Another run holds the activation fence.' })
    )
  } catch (error) {
    // A committed, running candidate stays adopted even if releasing its fence failed.
    if (running) {
      return activated()
    }
    const reason = `The cutover to server ${candidateVersion} stopped early: ${errorMessage(error)}`
    log(`[serve] ${reason}`)
    return { kind: 'unresolved', reason }
  } finally {
    unreserve()
  }
}
