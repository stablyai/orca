import { resolveAntigravityAutoSwitchStrategy } from '../../../shared/agent-accounts/antigravity/antigravity-account-switch-settings'
import {
  cutCooldownResetAt,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot
} from '../../../shared/settings/host-owned-settings'
import { antigravityChatSignIn } from '../../antigravity/chat/antigravity-chat-account'
import { findAntigravitySessionTranscript } from '../../antigravity/transcripts/antigravity-transcript-import'
import { getAntigravityAccountService } from '../../antigravity/accounts/native-account-host'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { antigravityHostAccountHome } from '../../antigravity/acp/antigravity-host-acp'
import type { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import { hostShellEnvironmentRevision } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import type { AccountSwitchSettings, AccountSwitchStatePatch } from './automatic-account-switch'
import {
  boundedSwitchAwait,
  SWITCH_BOUNDED_TIMEOUT,
  SWITCH_LOCAL_OP_TIMEOUT_MS
} from './automatic-switch-onward'
import { prepareAgyOnwardCut } from './automatic-switch-onward-cuts'
import {
  partitionAgyCutsByStrategy,
  readAgySwitchSnapshotAndEnv,
  recordAgySourceAndExcludedCuts,
  recordExcludedOnlyAgyBatch,
  sameAgySwitchSettings
} from './automatic-antigravity-strategy-exclusions'
import * as quotaCuts from './automatic-antigravity-quota-cuts'
import { openAgyAttempt, saveLateAgyCooldowns } from './automatic-antigravity-switch-deferral'
import {
  collectAgyGroupResets,
  commitAgySwitchSelection,
  agyStopped,
  recordAgySwitchOnlyStops
} from './automatic-antigravity-switch-commit'
import {
  isProvenChargeCut,
  type AutomaticAccountSwitchResult,
  type AutomaticAccountSwitchSkip,
  type HostAutomaticAccountSwitchRequest
} from './automatic-switch-adapter'

export type { HostAutomaticAccountSwitchRequest }
type Runtime = Parameters<typeof applyAntigravityAccountSelection>[0]

export async function switchAntigravityAfterLimit(
  input: HostAutomaticAccountSwitchRequest,
  deps: {
    runtime: Runtime
    settings: () => AccountSwitchSettings
    saveState: (patch: AccountSwitchStatePatch) => void
    flushState: () => Promise<void>
    launchEnvironment: (settings: AccountSwitchSettings) => Promise<NodeJS.ProcessEnv>
    now: () => number
    service?: Awaited<ReturnType<typeof getAntigravityAccountService>>
  }
): Promise<AutomaticAccountSwitchResult | undefined> {
  const { cuts } = quotaCuts.readAgySwitchCuts(input, deps.settings(), deps.now())
  if (!cuts.length) {
    return input.stop?.('source_unknown')
  }
  const service = deps.service ?? (await getAntigravityAccountService({ runtime: 'host' }))
  const request = { cuts, isCurrent: input.isCurrent }
  return quotaCuts.withQueuedAgyCuts(service, request, async (waiting) => {
    // A preceding selection may have rolled back its tentative cooldowns while this cut waited.
    let settings = deps.settings()
    const now = deps.now()
    const eligibleCuts = quotaCuts
      .readAgySwitchCuts(input, settings, now)
      .cuts.filter((e) => !e.trigger.cut.switchOnly || !agyStopped(service, e.cutId))
    if (!eligibleCuts.length) {
      return input.stop?.('person_or_newer_work')
    }
    const sameSettings = (latest = deps.settings()) => sameAgySwitchSettings(settings, latest)
    const { included: strategyEligibleCuts, excluded: strategyExcludedCuts } =
      partitionAgyCutsByStrategy(
        eligibleCuts,
        resolveAntigravityAutoSwitchStrategy(settings.antigravityAutoSwitchStrategy)
      )
    const signIn = antigravityChatSignIn.get().revision
    const envRev = hostShellEnvironmentRevision()
    const hostTarget = { runtime: 'host' as const, wslDistro: null }
    const stillValid = () =>
      settings.automaticAccountSwitching === true &&
      sameSettings() &&
      antigravityChatSignIn.get().revision === signIn &&
      hostShellEnvironmentRevision() === envRev
    const deadlineAt = now + SWITCH_LOCAL_OP_TIMEOUT_MS
    const bound = <T>(p: Promise<T>) =>
      boundedSwitchAwait(p, deadlineAt, deps.now).catch((e: unknown) =>
        e === SWITCH_BOUNDED_TIMEOUT ? input.stop?.('timeout') : Promise.reject(e)
      )
    const readSnapshotAndEnv = () =>
      readAgySwitchSnapshotAndEnv({
        service,
        settings,
        now,
        stillValid,
        bound,
        launchEnvironment: deps.launchEnvironment
      })
    const batchCtx = { now, deadlineAt, isCurrent: input.isCurrent, stillValid, settings, deps }
    if (!strategyEligibleCuts.length) {
      await recordExcludedOnlyAgyBatch({
        ...batchCtx,
        excluded: strategyExcludedCuts,
        readSnapshotAndEnv
      })
      return undefined
    }
    const run = await openAgyAttempt(
      service,
      input.isCurrent,
      strategyEligibleCuts,
      deps.now,
      sameSettings
    )
    if ('result' in run) {
      return run.result ?? input.stop?.(sameSettings() ? 'could-not-check' : 'person_or_newer_work')
    }
    const { snapshot, env } = await readSnapshotAndEnv()
    if (!snapshot || !env || !stillValid()) {
      return run.settle(
        input.stop?.(!snapshot || !env ? 'could-not-check' : 'person_or_newer_work')
      )
    }
    const homePath = resolveAntigravityHostHome(env, process.platform)
    const hostHome = antigravityHostAccountHome(homePath)
    // Record verified source cooldowns and excluded onward stops independently of switch outcome.
    const recorded = await recordAgySourceAndExcludedCuts({
      ...batchCtx,
      allCuts: eligibleCuts,
      excluded: strategyExcludedCuts,
      selectedAccountId: snapshot.selectedAccountId,
      accountIds: snapshot.accountIds,
      hostHome
    })
    settings = recorded.settings
    if (!recorded.valid) {
      return run.settle(input.stop?.('person_or_newer_work'))
    }
    const pickCandidate = quotaCuts.createAgyCandidatePicker(
      snapshot.backups,
      settings.accountCooldowns?.antigravity,
      hostTarget,
      now,
      STALE_THRESHOLD_MS,
      stillValid
    )
    const reasons: AutomaticAccountSwitchSkip[] = []
    const stops: string[] = []
    const selected = snapshot.selectedAccountId
    const saveStops = async () => {
      if (stops.length && stillValid()) {
        settings = await recordAgySwitchOnlyStops(stops, selected, deadlineAt, service, deps)
      }
    }
    for (const entry of run.due) {
      const entryDeadlineAt = deps.now() + SWITCH_LOCAL_OP_TIMEOUT_MS
      const { trigger, cutId, source, handle, group } = entry
      const { cut, home, onward } = trigger
      if (
        source !== snapshot.selectedAccountId ||
        !sameAccountHome(home, hostHome) ||
        !input.isCurrent(trigger)
      ) {
        continue
      }
      const handled = readAutomaticAccountSwitchHandledCuts(settings, 'antigravity')
      const onwardState = await prepareAgyOnwardCut(
        { trigger, cutId, source, handled, snapshot, service, stillValid },
        {
          ...deps,
          flushState: () =>
            boundedSwitchAwait(deps.flushState(), deadlineAt, deps.now).catch(() => {})
        },
        () => (settings = deps.settings()),
        reasons
      )
      if (!stillValid()) {
        return run.settle(input.stop?.('person_or_newer_work'))
      }
      if (onwardState.skip) {
        continue
      }
      const visited = new Set([...readHandledSwitchRoot(handled, cutId).visited, source])
      const resolution = onwardState.exhausted
        ? { reason: 'no-other-account' as const }
        : snapshot.backups.length
          ? pickCandidate(group, visited)
          : { reason: snapshot.noBackupReason }
      if (!resolution || !stillValid()) {
        return run.settle(input.stop?.('person_or_newer_work'))
      }
      if ('reason' in resolution) {
        if (!onward && cut.switchOnly) {
          stops.push(cutId)
        }
        await onwardState.pushReason(resolution.reason)
        continue
      }
      const { candidate } = resolution
      const current = () => stillValid() && input.isCurrent(trigger)
      if (handle && (onward ? onwardState.cause !== 'quota' : cut.switchOnly)) {
        const transcript = await bound(
          findAntigravitySessionTranscript({
            sessionId: trigger.id,
            providerSessionId: handle.nativeId,
            accountHome: home,
            launchEnv: env
          })
        )
        if (transcript === undefined || !stillValid()) {
          return run.settle(input.stop?.('person_or_newer_work'))
        }
        if (!input.isCurrent(trigger)) {
          continue
        }
        if (!transcript) {
          if (!onward && cut.switchOnly) {
            stops.push(cutId)
          }
          await onwardState.pushReason('history-cannot-move')
          continue
        }
      }
      await saveStops()
      if (!current()) {
        return run.settle(input.stop?.('person_or_newer_work'))
      }
      const triggerResetAt = onward
        ? onward.cause === 'quota'
          ? cutCooldownResetAt({ resetsAt: onward.resetsAt, turnEndedAt: onward.signedOutAt }, now)
          : 0
        : cut.switchOnly
          ? 0
          : cutCooldownResetAt(cut, now)
      const resets = collectAgyGroupResets(
        eligibleCuts,
        source,
        group,
        cutId,
        triggerResetAt,
        now,
        {
          isCurrent: input.isCurrent,
          handled: readAutomaticAccountSwitchHandledCuts(settings, 'antigravity'),
          reasons,
          accountCount: snapshot.accountCount,
          triggerHop: onwardState.hop,
          chargeTrigger: isProvenChargeCut(trigger),
          candidateAccountId: candidate.accountId
        }
      )
      const scanned = new Set<quotaCuts.QueuedCuts>()
      const outcome = await commitAgySwitchSelection({
        scanned,
        trigger,
        cutId,
        source,
        group,
        candidate,
        chosen: snapshot.backups.find((b) => b.account.id === candidate.accountId),
        ...resets,
        eligibleCuts,
        reasons,
        onwardMeta: onward ? onwardState : undefined,
        waiting,
        homePath,
        entryDeadlineAt,
        current,
        swallows: run.swallows,
        service,
        stop: input.stop && ((reason) => input.stop?.(run.blocked() ? 'could-not-check' : reason)),
        commitAtCut: input.commitAtCut,
        onSettingsUpdated: (next) => (settings = next),
        deps
      })
      if (outcome) {
        // Selection already committed, so its normal pane move must still run on a save failure.
        await saveLateAgyCooldowns(waiting, source, home, deps, scanned).catch((err: unknown) =>
          console.warn('[runtime] could not persist concurrent Antigravity quota resets', err)
        )
      }
      return run.end(outcome, entry, reasons)
    }
    await saveStops()
    if (reasons.length && !stillValid()) {
      return run.settle(input.stop?.('person_or_newer_work'))
    }
    input.stop?.('source_unknown')
    return run.settle(reasons.length ? { reasons } : undefined)
  })
}
