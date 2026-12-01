import type { ChildProcess } from 'node:child_process'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../../../shared/app-lifecycle/launch/single-instance-exit-code'
import { ORCAD_STARTUP_READINESS_TIMEOUT_MS } from '../../../../shared/remote-runtime/orcad-distribution/orcad-profile-preflight'
import {
  ORCAD_ACTIVATION_READINESS_TIMEOUT_TEST_ENV,
  ORCAD_SUPERVISOR_READY_MESSAGE_TYPE,
  orcadPendingActivationPath,
  orcadUpdateNoticePath,
  parseOrcadPendingActivationIntent,
  type OrcadPendingActivationIntent,
  type OrcadUpdateFailureNotice
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import {
  evaluateOrcadActivation,
  type OrcadActivationExpectation
} from '../../../../main/managed-server/activation/orcad-activation-gate'
import { resolveOrcadActivationReadinessTimeout } from '../../../../main/managed-server/activation/orcad-activation-lock'
import type { ServeReadiness } from '../../../../main/server/serve-readiness'
import {
  supervisedStopSignal,
  trackServeChild,
  untrackServeChild
} from '../supervision/serve-supervised-stop'

const CANDIDATE_STOP_GRACE_MS = 10_000

export type CandidateSupervisionHandoff = {
  release: () => void
  getObservedExit: () => { code: number | null; signal: NodeJS.Signals | null } | null
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EPERM'
  }
}

export async function claimPendingOrcadActivationIntent(options: {
  userDataPath: string
  exitCode: number
  childPid?: number | null
  isStopped: () => boolean
}): Promise<
  | { kind: 'intent'; intent: OrcadPendingActivationIntent }
  | { kind: 'none' }
  | { kind: 'interrupted' }
> {
  // A standby child that lost the profile lock never owns an active server's pending cutover.
  if (options.exitCode === SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE) {
    return { kind: 'none' }
  }
  const intent = await readPendingOrcadActivationIntent(options.userDataPath)
  if (!intent) {
    return { kind: 'none' }
  }
  const pidMismatched =
    options.childPid !== undefined &&
    options.childPid !== null &&
    intent.incumbentPid !== options.childPid
  if (pidMismatched) {
    if (!isProcessAlive(intent.incumbentPid)) {
      await rm(orcadPendingActivationPath(options.userDataPath), { force: true }).catch(
        () => undefined
      )
    }
    return { kind: 'none' }
  }
  if (options.isStopped()) {
    await rm(orcadPendingActivationPath(options.userDataPath), { force: true }).catch(
      () => undefined
    )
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
  return { kind: 'intent', intent }
}

export async function readPendingOrcadActivationIntent(
  userDataPath: string
): Promise<OrcadPendingActivationIntent | null> {
  try {
    return parseOrcadPendingActivationIntent(
      await readFile(orcadPendingActivationPath(userDataPath), 'utf8')
    )
  } catch {
    return null
  }
}

export async function writeOrcadUpdateFailureNotice(
  userDataPath: string,
  targetVersion: string,
  message: string
): Promise<void> {
  const path = orcadUpdateNoticePath(userDataPath)
  const tempPath = `${path}.${process.pid}.tmp`
  const notice: OrcadUpdateFailureNotice = {
    schemaVersion: 1,
    failurePhase: 'install',
    targetVersion,
    message,
    failedAt: new Date().toISOString()
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(tempPath, `${JSON.stringify(notice, null, 2)}\n`, { mode: 0o600 })
  await rename(tempPath, path)
}

export async function clearOrcadUpdateFailureNotice(userDataPath: string): Promise<void> {
  await rm(orcadUpdateNoticePath(userDataPath), { force: true }).catch(() => undefined)
}

function parseCandidateReadyMessage(value: unknown): ServeReadiness | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const type = 'type' in value ? value.type : undefined
  const readiness = 'readiness' in value ? value.readiness : undefined
  if (type !== ORCAD_SUPERVISOR_READY_MESSAGE_TYPE || !readiness || typeof readiness !== 'object') {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: candidate IPC readiness fields are validated by evaluateOrcadActivation before activation.
  return readiness as ServeReadiness
}

export function configuredOrcadReadinessTimeoutMs(): number {
  const raw = process.env[ORCAD_ACTIVATION_READINESS_TIMEOUT_TEST_ENV]
  const parsed = raw ? Number(raw) : undefined
  return resolveOrcadActivationReadinessTimeout(
    parsed !== undefined && Number.isSafeInteger(parsed) ? parsed : undefined,
    ORCAD_STARTUP_READINESS_TIMEOUT_MS
  )
}

export async function stopChildAndWait(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return
  }
  await new Promise<void>((resolveExit) => {
    const killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
    }, CANDIDATE_STOP_GRACE_MS)
    killTimer.unref?.()
    child.once('exit', () => {
      clearTimeout(killTimer)
      resolveExit()
    })
    child.kill('SIGTERM')
  })
}

export async function spawnAndJudgeForegroundCandidate(options: {
  spec: ProcessSpec
  spawnChild: (spec: ProcessSpec) => ChildProcess
  expected: OrcadActivationExpectation
  timeoutMs: number
  isStopped: () => boolean
}): Promise<
  | {
      outcome: 'activated'
      child: ChildProcess
      readiness: ServeReadiness
      handoff: CandidateSupervisionHandoff
    }
  | { outcome: 'rejected'; reason: string }
  | { outcome: 'interrupted' }
> {
  const child = options.spawnChild(options.spec)
  const stopSignal = supervisedStopSignal()
  const tracked = {
    pid: child.pid ?? null,
    stop: () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
      }
    }
  }
  const onStopAbort = (): void => {
    tracked.stop()
  }
  stopSignal.addEventListener('abort', onStopAbort, { once: true })
  trackServeChild(tracked)
  const releaseBase = (): void => {
    stopSignal.removeEventListener('abort', onStopAbort)
    untrackServeChild(tracked)
  }

  type WaitResult =
    | { kind: 'ready'; readiness: ServeReadiness }
    | { kind: 'exit'; code: number | null; signal: NodeJS.Signals | null }
    | { kind: 'error'; error: Error }
    | { kind: 'timeout' }
    | { kind: 'stopped' }

  const waitResult = await new Promise<WaitResult>((resolveWait) => {
    if (options.isStopped() || stopSignal.aborted) {
      resolveWait({ kind: 'stopped' })
      return
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      resolveWait({ kind: 'exit', code: child.exitCode, signal: child.signalCode })
      return
    }
    let settled = false
    const finish = (result: WaitResult): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      stopSignal.removeEventListener('abort', onWaitStop)
      child.off('message', onMessage)
      child.off('exit', onExit)
      child.off('error', onError)
      resolveWait(result)
    }
    const onWaitStop = (): void => finish({ kind: 'stopped' })
    const onMessage = (value: unknown): void => {
      const readiness = parseCandidateReadyMessage(value)
      if (readiness) {
        finish({ kind: 'ready', readiness })
      }
    }
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      finish({ kind: 'exit', code, signal })
    }
    const onError = (error: Error): void => {
      finish({ kind: 'error', error })
    }
    const timer = setTimeout(() => finish({ kind: 'timeout' }), options.timeoutMs)
    stopSignal.addEventListener('abort', onWaitStop, { once: true })
    child.on('message', onMessage)
    child.once('exit', onExit)
    child.once('error', onError)
  })

  if (options.isStopped() || waitResult.kind === 'stopped') {
    await stopChildAndWait(child)
    releaseBase()
    return { outcome: 'interrupted' }
  }
  if (waitResult.kind === 'error') {
    releaseBase()
    return { outcome: 'rejected', reason: `Could not start candidate: ${waitResult.error.message}` }
  }
  if (waitResult.kind === 'exit') {
    releaseBase()
    return {
      outcome: 'rejected',
      reason: `Candidate exited before readiness (code=${String(waitResult.code)}, signal=${String(waitResult.signal)}).`
    }
  }
  if (waitResult.kind === 'timeout') {
    await stopChildAndWait(child)
    releaseBase()
    return {
      outcome: 'rejected',
      reason: `Candidate did not report readiness within ${options.timeoutMs}ms.`
    }
  }

  const verdict = evaluateOrcadActivation(waitResult.readiness, options.expected)
  if (verdict.decision === 'activate') {
    // Keep child tracked and observe exits across commit and lock release until supervision attaches.
    let observedExit: { code: number | null; signal: NodeJS.Signals | null } | null =
      child.exitCode !== null || child.signalCode !== null
        ? { code: child.exitCode, signal: child.signalCode }
        : null
    const onPromotedExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      observedExit ??= { code, signal }
    }
    if (!observedExit) {
      child.once('exit', onPromotedExit)
    }
    const handoff: CandidateSupervisionHandoff = {
      release: () => {
        child.off('exit', onPromotedExit)
        releaseBase()
      },
      getObservedExit: () =>
        observedExit ??
        (child.exitCode !== null || child.signalCode !== null
          ? { code: child.exitCode, signal: child.signalCode }
          : null)
    }
    return { outcome: 'activated', child, readiness: waitResult.readiness, handoff }
  }
  await stopChildAndWait(child)
  releaseBase()
  return { outcome: 'rejected', reason: verdict.reason }
}
