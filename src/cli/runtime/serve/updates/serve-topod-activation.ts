/** Cuts a supervised server over to a staged build under the activation journal, so any interruption ends on one proven slot. */
import { randomUUID } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import type { ProcessSpec } from '@topo/process-host/process-spec'
import { errorMessage } from '../../../../shared/errors/error-message'
import { TOPOD_STARTUP_READINESS_TIMEOUT_MS } from '../../../../shared/remote-runtime/topod-distribution/topod-profile-preflight'
import type { ServeTopoAppArgs } from '../../../../shared/remote-runtime/serve-supervisor/topod-serve-argv'
import type { TopodHostTransport } from '../../../../main/managed-server/install/topod-host-transport'
import {
  captureTopodActivationSnapshot,
  computeRemoteInstallDir,
  createTopodActivationTransaction,
  TOPOD_INSTALL_MODEL,
  topodSnapshotDirName,
  readTopodActivationRecordStrict,
  readTopodCandidateProcess,
  resolveTopodActivationReadinessTimeout,
  withTopodActivationCandidateProcess,
  withTopodActivationIncumbentStopped,
  withTopodActivationLock,
  withTopodActivationSnapshot,
  writeTopodActivationTransaction
} from '../../../../main/managed-server/topod-serve-update-runtime'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { topodServeProcessSpec } from '../startup/serve-topod-launch'
import { supervisedStopSignal } from '../supervision/serve-supervised-stop'
import {
  launchForegroundCandidate,
  type CandidateSupervisionHandoff
} from './serve-topod-candidate-launch'
import {
  commitActivatedTopodSlot,
  resolveCutoverIncumbent,
  settleUnactivatedTopodCandidate
} from './serve-topod-cutover-settlement'
import {
  claimPendingTopodActivationIntent,
  consumePendingTopodActivationIntent,
  refusePendingTopodActivationIntent,
  type ServeChildExit
} from './serve-topod-pending-intent'
import { resolveTopodSlotRuntime } from './serve-topod-pinned-runtime'
import {
  rememberSupervisorFenceTokens,
  reserveSupervisedProfileState,
  supervisedTopodSlotOptions
} from './serve-topod-recovery-options'

/** A committed candidate that is still running, for ordinary supervision to adopt. */
export type RunningTopodCandidate = {
  spec: ProcessSpec
  child: ChildProcess
  handoff: CandidateSupervisionHandoff
}

export type SupervisedTopodCutoverResult =
  | { kind: 'none' }
  /** `running` is null when the child ended during the commit: boot the committed slot. */
  | { kind: 'activated'; running: RunningTopodCandidate | null }
  /** State is proven as the incumbent left it: start the incumbent again. */
  | { kind: 'rolled-back' }
  | { kind: 'interrupted' }
  /** Fence, journal and snapshot are retained; nothing may be started against this profile. */
  | { kind: 'fenced'; reason: string }
  /** The journal decides at the next boot selection. */
  | { kind: 'unresolved'; reason: string }

export async function executeSupervisedTopodCutover(options: {
  appRoot: string
  userDataPath: string
  args: ServeTopoAppArgs
  baseEnv: NodeJS.ProcessEnv
  webClientRoot?: string
  speechRecognizerDir?: string
  /** How the server that may have requested the cutover ended. */
  exit: ServeChildExit
  conn: TopodHostTransport
  host: RemoteHostPlatform
  spawnChild: (spec: ProcessSpec) => ChildProcess
  readinessTimeoutMs?: number
  log?: (line: string) => void
}): Promise<SupervisedTopodCutoverResult> {
  const { userDataPath } = options
  const isStopped = (): boolean => supervisedStopSignal().aborted
  const claimed = await claimPendingTopodActivationIntent({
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
  const slotOpts = supervisedTopodSlotOptions(options)
  rememberSupervisorFenceTokens(userDataPath)

  let running: RunningTopodCandidate | null = null
  let reservation: ReturnType<typeof reserveSupervisedProfileState> | undefined
  const unreserve = (): void => void reservation?.release()
  const activated = (): SupervisedTopodCutoverResult => ({ kind: 'activated', running })
  try {
    return await withTopodActivationLock<SupervisedTopodCutoverResult>(
      slotOpts,
      async (lock) => {
        const refuse = async (why: string): Promise<SupervisedTopodCutoverResult> => {
          await refusePendingTopodActivationIntent(userDataPath, intent, why)
          return { kind: 'rolled-back' }
        }
        const recordBefore = await readTopodActivationRecordStrict(slotOpts)
        const candidateDir = computeRemoteInstallDir(
          TOPOD_INSTALL_MODEL,
          userDataPath,
          candidateVersion
        )
        const runtime = await resolveTopodSlotRuntime(options, candidateDir)
        if (!runtime) {
          return refuse(`candidate slot ${candidateVersion} is missing its runtime executable.`)
        }
        // Without a provable way back the incumbent is restarted rather than replaced.
        let resolved
        try {
          resolved = await resolveCutoverIncumbent({
            appRoot: options.appRoot,
            fromVersion: intent.fromVersion,
            recordBefore,
            slotOpts
          })
        } catch (error) {
          return refuse(`the build to return to could not be identified: ${errorMessage(error)}`)
        }
        const { incumbent, previousBase, effectiveRecordBefore } = resolved
        if (isStopped()) {
          await refuse('the server was stopped before the cutover.')
          return { kind: 'interrupted' }
        }

        const startedAt = new Date()
        let transaction = withTopodActivationIncumbentStopped(
          createTopodActivationTransaction({
            transactionId: randomUUID(),
            candidateVersion,
            appVersion: intent.candidateAppVersion,
            recordBefore,
            snapshotDirName: topodSnapshotDirName(candidateVersion, startedAt.getTime()),
            now: startedAt
          }),
          startedAt
        )
        // One write at a time, and settlement waits for the last: a late write must not outlive the fence.
        let journaling = Promise.resolve()
        const journal = (next: typeof transaction): Promise<void> => {
          transaction = next
          journaling = journaling.then(() => writeTopodActivationTransaction(slotOpts, next))
          return journaling
        }
        await journal(transaction)
        lock.retainOnError()
        await consumePendingTopodActivationIntent(userDataPath)

        // The identity write of a candidate that already ended must land before settlement drains the journal.
        let arming: Promise<void> | undefined
        const settle = async (
          why: string,
          launched: boolean,
          restoredResult: SupervisedTopodCutoverResult
        ): Promise<SupervisedTopodCutoverResult> => {
          await arming?.catch(() => undefined)
          await journaling.catch(() => undefined)
          unreserve()
          const settled = await settleUnactivatedTopodCandidate({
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
        const rolledBack: SupervisedTopodCutoverResult = { kind: 'rolled-back' }

        if (isStopped()) {
          return settle('the server was stopped before the cutover.', false, {
            kind: 'interrupted'
          })
        }
        // No other server is admitted from the snapshot until the candidate holds the profile lock.
        try {
          reservation = reserveSupervisedProfileState(userDataPath)
        } catch (error) {
          return settle(`the profile is in use: ${errorMessage(error)}`, false, rolledBack)
        }
        const captured = await captureTopodActivationSnapshot(
          slotOpts,
          transaction,
          effectiveRecordBefore
        )
        if (captured.state === 'failed') {
          const detail = captured.reason ? `: ${captured.reason}` : ''
          return settle(`profile state could not be snapshotted${detail}.`, false, rolledBack)
        }
        await journal(withTopodActivationSnapshot(transaction, captured.state, new Date()))
        if (isStopped()) {
          return settle('the server was stopped during the cutover.', false, {
            kind: 'interrupted'
          })
        }

        const spec = topodServeProcessSpec(
          {
            kind: 'topod',
            runtime: runtime.runtime,
            // Node slots boot through the launcher (digest-verified); standalone Bun slots run their embedded server directly.
            entry: runtime.launcherEntry,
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
          timeoutMs: resolveTopodActivationReadinessTimeout(
            options.readinessTimeoutMs,
            TOPOD_STARTUP_READINESS_TIMEOUT_MS
          ),
          // Journaled before the child may take the profile, so recovery can stop exactly this process.
          beforeArm: (child) =>
            (arming = (async () => {
              const candidateProcess =
                child.pid === undefined ? null : await readTopodCandidateProcess(child.pid)
              if (!candidateProcess) {
                throw new Error('the candidate process could not be identified.')
              }
              await journal(
                withTopodActivationCandidateProcess(transaction, candidateProcess, new Date())
              )
              reservation?.releaseOnceOwnedBy(candidateProcess)
            })()),
          commit: () =>
            (commit = journaling.then(() =>
              commitActivatedTopodSlot({
                slotOpts,
                userDataPath,
                intent,
                recordBefore: effectiveRecordBefore,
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
