import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { AGY_HOST_SELECTION } from '../../antigravity/agy-account-selection'
import {
  isEligibleInactiveAntigravityCredential,
  toInactiveAntigravityRecordInput
} from '../providers/antigravity/antigravity-inactive-account-usage'
import { isAntigravityUsageRuntimeUnsupported } from '../providers/antigravity/antigravity-usage-fetcher'
import { savedReadingIds } from './inactive-antigravity-read-status'
import {
  canRunPass,
  isWithinReadFloor,
  prepareInactiveRunner,
  probeInactiveAccount,
  type InactiveAntigravityProbeOutcome,
  type InactiveAntigravityQueueHost
} from './service-inactive-antigravity'
import { STALE_THRESHOLD_MS, type SwitchAccountCheckResult } from './service-types'

function classifyProbeOutcome(
  probe: InactiveAntigravityProbeOutcome,
  isCancelled: () => boolean
): { result: SwitchAccountCheckResult; aborted?: boolean } {
  const { outcome, finishedAt } = probe
  if (isCancelled() || (outcome?.kind === 'skipped' && outcome.probed)) {
    return { result: { kind: 'unchecked' }, aborted: true }
  }
  if (!outcome) {
    return { result: { kind: 'unchecked' } }
  }
  if (outcome.kind === 'skipped' || outcome.kind === 'unsupported-runtime') {
    return { result: { kind: 'skipped' } }
  }
  return outcome.kind === 'sign-in-hold'
    ? { result: { kind: 'rejected', signedOutAt: finishedAt } }
    : outcome.kind === 'ok'
      ? { result: { kind: 'ok', reading: outcome.limits } }
      : { result: { kind: 'unchecked' } }
}

/** Single-account inactive usage check before an automatic switch; respects all holds and read floors. */
export async function verifySingleInactiveAntigravityAccount(
  host: InactiveAntigravityQueueHost,
  accountId: string,
  signal: AbortSignal
): Promise<{ result: SwitchAccountCheckResult; aborted?: boolean }> {
  const recorder = host.recorder()
  const target = host.target()
  const targetKey = localAccountRuntimeTargetKey(target)
  if (!canRunPass(host, recorder) || isAntigravityUsageRuntimeUnsupported(targetKey)) {
    return { result: { kind: 'skipped' } }
  }
  const startGeneration = host.antigravityGeneration()
  const isCancelled = (): boolean =>
    signal.aborted ||
    host.isStopped() ||
    !host.isEnabled() ||
    host.antigravityGeneration() !== startGeneration ||
    localAccountRuntimeTargetKey(host.target()) !== targetKey
  const snapshot = await recorder.readInactiveCandidates!(target, signal)
  if (isCancelled()) {
    return { result: { kind: 'unchecked' }, aborted: true }
  }
  const account = snapshot.accounts.find((a) => a.id === accountId)
  const skipActiveId =
    snapshot.activeAccountId ?? (snapshot.hasActiveLogin ? snapshot.selectedAccountId : null)
  if (
    !account ||
    account.id === skipActiveId ||
    AGY_HOST_SELECTION.hasTrackedProcess(account.id) ||
    !isEligibleInactiveAntigravityCredential(account.credentials)
  ) {
    return { result: { kind: 'skipped' } }
  }
  const held = host.state.signInHolds.get(account.id)
  if (held === account.credentials) {
    return { result: { kind: 'rejected', signedOutAt: Date.now() } }
  }
  if (held !== undefined) {
    host.state.signInHolds.delete(account.id)
  }
  const now = Date.now()
  if (
    account.storedReading?.status === 'ok' &&
    account.storedReading.error === null &&
    now - account.storedReading.updatedAt <= STALE_THRESHOLD_MS
  ) {
    return { result: { kind: 'ok', reading: account.storedReading } }
  }
  const inFlight = host.state.inFlightProbes.get(account.id)
  if (inFlight) {
    const joined = await waitForPromiseWithSignal(inFlight, signal).catch(() => null)
    return joined
      ? classifyProbeOutcome(joined, isCancelled)
      : { result: { kind: 'unchecked' }, aborted: true }
  }
  if (
    isWithinReadFloor(
      account.storedReadingUpdatedAt,
      host.state.lastReadAt.get(account.id),
      false,
      now
    )
  ) {
    return { result: { kind: 'unchecked' } }
  }
  const runner = await prepareInactiveRunner(host, signal, isCancelled)
  if (isCancelled()) {
    return { result: { kind: 'unchecked' }, aborted: true }
  }
  if (!runner || AGY_HOST_SELECTION.hasTrackedProcess(account.id)) {
    return { result: { kind: 'skipped' } }
  }
  if (host.state.signInHolds.get(account.id) === account.credentials) {
    return { result: { kind: 'rejected', signedOutAt: Date.now() } }
  }
  const inFlightAfterRunner = host.state.inFlightProbes.get(account.id)
  if (inFlightAfterRunner) {
    const joined = await waitForPromiseWithSignal(inFlightAfterRunner, signal).catch(() => null)
    return joined
      ? classifyProbeOutcome(joined, isCancelled)
      : { result: { kind: 'unchecked' }, aborted: true }
  }
  if (isWithinReadFloor(null, host.state.lastReadAt.get(account.id), false, Date.now())) {
    return { result: { kind: 'unchecked' } }
  }
  const probe = await probeInactiveAccount(host, account, runner, signal)
  const recordInput = toInactiveAntigravityRecordInput(account, probe.outcome)
  if (recordInput) {
    const updated = await recorder.recordInactiveReadings!(target, [recordInput]).catch(() => null)
    if (updated && !isCancelled()) {
      host.publishAccounts(updated, targetKey)
    }
    // Why: a saved ok read settles the row whether a pass left it reading or an earlier read failed.
    const status = host.state.readStatus.get(account.id)
    // stop() clears every status first, so a save that lands after it finds none and writes nothing.
    if (probe.outcome?.kind === 'ok' && status) {
      if (!updated) {
        host.state.readStatus.set(account.id, 'failed')
      } else if (status === 'reading' || savedReadingIds(updated, [recordInput]).length > 0) {
        host.state.readStatus.delete(account.id)
      }
      host.publishReadStatus()
    }
  }
  return classifyProbeOutcome(probe, isCancelled)
}
