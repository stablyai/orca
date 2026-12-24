/** Cuts a supervised server over to a staged build under the activation journal, so any interruption ends on one proven slot. */
import { randomUUID } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { errorMessage } from '../../../../shared/errors/error-message'
import { ORCAD_STARTUP_READINESS_TIMEOUT_MS } from '../../../../shared/remote-runtime/orcad-distribution/orcad-profile-preflight'
import { hasCompleteNodeCli } from '../../../../shared/remote-runtime/serve-supervisor/orcad-node-cli'
import type { ServeOrcaAppArgs } from '../../../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import type { OrcadHostTransport } from '../../../../main/managed-server/install/orcad-host-transport'
import {
  captureOrcadActivationSnapshot,
  computeRemoteInstallDir,
  createOrcadActivationTransaction,
  ORCAD_INSTALL_MODEL,
  orcadSnapshotDirName,
  readOrcadActivationRecordStrict,
  readOrcadCandidateProcess,
  resolveOrcadActivationReadinessTimeout,
  withOrcadActivationCandidateProcess,
  withOrcadActivationIncumbentStopped,
  withOrcadActivationLock,
  withOrcadActivationSnapshot,
  writeOrcadActivationTransaction
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { orcadServeProcessSpec } from '../startup/serve-orcad-launch'
import { supervisedStopSignal } from '../supervision/serve-supervised-stop'
import { candidateFailureIsBuns } from './serve-orcad-bun-watch'
import { launchForegroundCandidate } from './serve-orcad-candidate-launch'
import {
  commitActivatedOrcadSlot,
  resolveCutoverIncumbent,
  settleUnactivatedOrcadCandidate
} from './serve-orcad-cutover-settlement'
import {
  claimPendingOrcadActivationIntent,
  consumePendingOrcadActivationIntent,
  refusePendingOrcadActivationIntent,
  type ServeChildExit
} from './serve-orcad-pending-intent'
import type {
  RunningOrcadCandidate,
  SupervisedOrcadCutoverResult
} from './serve-orcad-cutover-result'
import { resolveOrcadSlotRuntime } from './serve-orcad-pinned-runtime'
import {
  rememberSupervisorFenceTokens,
  reserveSupervisedProfileState,
  supervisedOrcadSlotOptions
} from './serve-orcad-recovery-options'

export async function executeSupervisedOrcadCutover(options: {
  appRoot: string
  userDataPath: string
  args: ServeOrcaAppArgs
  baseEnv: NodeJS.ProcessEnv
  webClientRoot?: string
  speechRecognizerDir?: string
  appImagePath?: string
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
  let reservation: ReturnType<typeof reserveSupervisedProfileState> | undefined
  const unreserve = (): void => void reservation?.release()
  const activated = (): SupervisedOrcadCutoverResult => ({ kind: 'activated', running })
  try {
    return await withOrcadActivationLock<SupervisedOrcadCutoverResult>(
      slotOpts,
      async (lock) => {
        const refuse = async (why: string): Promise<SupervisedOrcadCutoverResult> => {
          await refusePendingOrcadActivationIntent(userDataPath, intent, why)
          return { kind: 'rolled-back' }
        }
        const recordBefore = await readOrcadActivationRecordStrict(slotOpts)
        const candidateDir = computeRemoteInstallDir(
          ORCAD_INSTALL_MODEL,
          userDataPath,
          candidateVersion
        )
        const runtime = await resolveOrcadSlotRuntime(options, candidateDir)
        if (!runtime) {
          const reason = `candidate slot ${candidateVersion} is missing its runtime executable or a valid CLI package.`
          await refuse(reason)
          return { kind: 'rolled-back', rejected: { intent, reason } }
        }
        // Without a provable way back the incumbent is restarted rather than replaced.
        let resolved
        try {
          resolved = await resolveCutoverIncumbent({
            appRoot: options.appRoot,
            userDataPath,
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
        const rolledBack: SupervisedOrcadCutoverResult = { kind: 'rolled-back' }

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
        const captured = await captureOrcadActivationSnapshot(
          slotOpts,
          transaction,
          effectiveRecordBefore
        )
        if (captured.state === 'failed') {
          const detail = captured.reason ? `: ${captured.reason}` : ''
          return settle(`profile state could not be snapshotted${detail}.`, false, rolledBack)
        }
        await journal(withOrcadActivationSnapshot(transaction, captured.state, new Date()))
        if (isStopped()) {
          return settle('the server was stopped during the cutover.', false, {
            kind: 'interrupted'
          })
        }

        const spec = orcadServeProcessSpec(
          {
            kind: 'orcad',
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
          options.appImagePath,
          { candidateTransactionId: transaction.transactionId }
        )
        log(
          `[serve] Starting candidate server ${intent.candidateAppVersion} (${candidateVersion}).`
        )
        const launchedAt = Date.now()
        let commit: Promise<void> | undefined
        let cliFailure: string | undefined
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
            (commit = journaling.then(async () => {
              // The candidate can bind without ever loading the supervisor's CLI sibling.
              if (!runtime.isStandalone && !(await hasCompleteNodeCli(candidateDir))) {
                cliFailure = 'The candidate CLI became incomplete during startup.'
                throw new Error(cliFailure)
              }
              await commitActivatedOrcadSlot({
                slotOpts,
                userDataPath,
                intent,
                recordBefore: effectiveRecordBefore,
                snapshot: captured.snapshot,
                transaction,
                previousBase
              })
            }))
        })
        if (judged.outcome === 'activated') {
          running = {
            version: candidateVersion,
            isBun: runtime.isStandalone,
            startedAt: launchedAt,
            spec,
            child: judged.child,
            handoff: judged.handoff
          }
          log(`[serve] Activated server ${intent.candidateAppVersion} (${candidateVersion}).`)
          return activated()
        }
        if (commit) {
          // Once a commit write began, only the journal can say which slot owns the profile.
          const committed = await commit.then(
            () => true,
            () => false
          )
          if (cliFailure) {
            return settle(cliFailure, true, rolledBack)
          }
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
          ? settle(
              judged.reason,
              true,
              runtime.isStandalone && !judged.excused && candidateFailureIsBuns(judged.exit)
                ? { kind: 'rolled-back', rejected: { intent, reason: judged.reason } }
                : rolledBack
            )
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
