import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot
} from '#shared/settings/host-owned-settings'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import { readAgySwitchBackups } from '../../antigravity/accounts/agy-quota-group'
import { resolvePromptFreeLogin } from '../../antigravity/accounts/native-account-usage-reading'
import { agyDirectLoginRevision } from '../../antigravity/login/agy-direct-login-revision'
import { antigravityChatSignIn } from '../../antigravity/chat/antigravity-chat-account'
import { antigravitySignInHoldsNativeLogin } from '../../antigravity/chat/antigravity-chat-sign-in'
import { findAntigravitySessionTranscript } from '../../antigravity/transcripts/antigravity-transcript-import'
import { getAntigravityAccountService } from '../../antigravity/accounts/native-account-host'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { antigravityHostAccountHome } from '../../antigravity/acp/antigravity-host-acp'
import type { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import { hostShellEnvironmentRevision } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings,
  type AccountSwitchStatePatch
} from './automatic-account-switch'
import {
  boundedSwitchAwait,
  SWITCH_BOUNDED_TIMEOUT,
  SWITCH_LOCAL_OP_TIMEOUT_MS
} from './automatic-switch-onward'
import { prepareAgyOnwardCut } from './automatic-switch-onward-cuts'
import { recordAgySourceCooldowns } from './automatic-switch-source-recording'
import * as quotaCuts from './automatic-antigravity-quota-cuts'
import { openAgyAttempt, saveLateAgyCooldowns } from './automatic-antigravity-switch-deferral'
import {
  collectAgyGroupResets,
  commitAgySwitchSelection,
  agyStopped,
  recordAgySwitchOnlyStops
} from './automatic-antigravity-switch-commit'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSkip,
  HostAutomaticAccountSwitchRequest
} from './automatic-switch-adapter'

export type { HostAutomaticAccountSwitchRequest }
type Runtime = Parameters<typeof applyAntigravityAccountSelection>[0]
type AgyAccountService = Awaited<ReturnType<typeof getAntigravityAccountService>>

const onlyUnselectedAgyCuts = (cuts: readonly { source: string }[]): boolean =>
  cuts.every((entry) => entry.source === quotaCuts.UNSELECTED_AGY_SOURCE)

async function hasUnselectedSavedAccounts(service: AgyAccountService): Promise<boolean> {
  const selection = await service.readSelection().catch(() => null)
  return Boolean(selection && selection.selectedAccountId === null && selection.accountIds.length)
}

function readAgySwitchSnapshot(
  service: AgyAccountService,
  settings: AccountSwitchSettings,
  now: number
) {
  return service.runPromptFreeUsageOp(async (usageDeps, persistVerified) => {
    const vault = await usageDeps.store.read()
    const activeAccountId =
      vault.selectedAccountId === null
        ? (await resolvePromptFreeLogin(usageDeps, vault, persistVerified)).activeAccountId
        : null
    return readAgySwitchBackups(
      vault,
      usageDeps.parseCredential,
      readPausedAccountIds(settings, 'antigravity'),
      now,
      activeAccountId
    )
  })
}

const resolveAgyCutSource = (
  entry: { trigger: AutomaticAccountSwitchCut; source: string },
  snapshot: { selectedAccountId: string; explicitSelection: boolean }
): string | undefined =>
  entry.source === quotaCuts.UNSELECTED_AGY_SOURCE
    ? !snapshot.explicitSelection &&
      quotaCuts.agyCutAccount(entry.trigger, quotaCuts.UNSELECTED_AGY_SOURCE) ===
        quotaCuts.UNSELECTED_AGY_SOURCE
      ? snapshot.selectedAccountId
      : undefined
    : entry.source

export async function switchAntigravityAfterLimit(
  input: HostAutomaticAccountSwitchRequest,
  deps: {
    runtime: Runtime
    settings: () => AccountSwitchSettings
    saveState: (patch: AccountSwitchStatePatch) => void
    flushState: () => Promise<void>
    launchEnvironment: (settings: AccountSwitchSettings) => Promise<NodeJS.ProcessEnv>
    now: () => number
    service?: AgyAccountService
  }
): Promise<AutomaticAccountSwitchResult | undefined> {
  const { cuts } = quotaCuts.readAgySwitchCuts(
    input,
    deps.settings(),
    deps.now(),
    quotaCuts.UNSELECTED_AGY_SOURCE
  )
  if (!cuts.length) {
    return input.stop?.('source_unknown')
  }
  const service = deps.service ?? (await getAntigravityAccountService({ runtime: 'host' }))
  if (onlyUnselectedAgyCuts(cuts) && !(await hasUnselectedSavedAccounts(service))) {
    return input.stop?.('source_unknown')
  }
  const request = { cuts, isCurrent: input.isCurrent }
  return quotaCuts.withQueuedAgyCuts(service, request, async (waiting) => {
    // A preceding selection may have rolled back its tentative cooldowns while this cut waited.
    let settings = deps.settings()
    const now = deps.now()
    const directLoginRev = agyDirectLoginRevision()
    const rawEligibleCuts = quotaCuts
      .readAgySwitchCuts(input, settings, now, quotaCuts.UNSELECTED_AGY_SOURCE)
      .cuts.filter((e) => !e.trigger.cut.switchOnly || !agyStopped(service, e.cutId))
    if (!rawEligibleCuts.length) {
      return input.stop?.('person_or_newer_work')
    }
    if (onlyUnselectedAgyCuts(rawEligibleCuts) && !(await hasUnselectedSavedAccounts(service))) {
      return input.stop?.('source_unknown')
    }
    const sameSettings = (latest = deps.settings()) =>
      !antigravitySignInHoldsNativeLogin() &&
      sameAutomaticSwitchSettings('antigravity', settings, latest) &&
      latest.antigravityChatAuth === settings.antigravityChatAuth &&
      latest.nativeChatInheritShellEnvironment === settings.nativeChatInheritShellEnvironment &&
      latest.nativeChatShellEnvironmentVariables === settings.nativeChatShellEnvironmentVariables
    const run = await openAgyAttempt(
      service,
      input.isCurrent,
      rawEligibleCuts,
      deps.now,
      sameSettings
    )
    if ('result' in run) {
      return run.result ?? input.stop?.(sameSettings() ? 'could-not-check' : 'person_or_newer_work')
    }
    const signIn = antigravityChatSignIn.get().revision
    const envRev = hostShellEnvironmentRevision()
    const hostTarget = { runtime: 'host' as const, wslDistro: null }
    const stillValid = () =>
      isAutomaticSwitchingOn(settings, 'antigravity') &&
      sameSettings() &&
      antigravityChatSignIn.get().revision === signIn &&
      hostShellEnvironmentRevision() === envRev

    const deadlineAt = now + SWITCH_LOCAL_OP_TIMEOUT_MS
    const bound = <T>(p: Promise<T>) =>
      boundedSwitchAwait(p, deadlineAt, deps.now).catch((e: unknown) =>
        e === SWITCH_BOUNDED_TIMEOUT ? input.stop?.('timeout') : Promise.reject(e)
      )
    const snapshot = await bound(readAgySwitchSnapshot(service, settings, now))
    const env = snapshot && stillValid() ? await bound(deps.launchEnvironment(settings)) : undefined
    if (!snapshot || !env || !stillValid()) {
      const stopReason =
        !snapshot && onlyUnselectedAgyCuts(rawEligibleCuts)
          ? 'source_unknown'
          : !snapshot || !env
            ? 'could-not-check'
            : 'person_or_newer_work'
      return run.settle(input.stop?.(stopReason))
    }
    const eligibleCuts = rawEligibleCuts.flatMap((entry) => {
      const source = resolveAgyCutSource(entry, snapshot)
      return source ? [{ ...entry, source }] : []
    })
    const homePath = resolveAntigravityHostHome(env, process.platform)
    const hostHome = antigravityHostAccountHome(homePath)
    // Record verified source cooldowns independently of current selection, backups, or switch outcome.
    settings = recordAgySourceCooldowns(
      eligibleCuts,
      automaticAccountSwitchAfter(settings, 'antigravity'),
      now,
      snapshot.accountIds,
      hostHome,
      input.isCurrent,
      deps
    )
    const pickCandidate = quotaCuts.createAgyCandidatePicker(
      snapshot.backups,
      settings,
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
    const matchUnselected = !snapshot.explicitSelection
    const local = run.due.some(
      (entry) =>
        resolveAgyCutSource(entry, snapshot) === selected &&
        sameAccountHome(entry.trigger.home, hostHome) &&
        input.isCurrent(entry.trigger)
    )
    for (const entry of run.due) {
      const entryDeadlineAt = deps.now() + SWITCH_LOCAL_OP_TIMEOUT_MS
      const { trigger, cutId, handle, group } = entry
      const entrySource = resolveAgyCutSource(entry, snapshot)
      const source = trigger.spentHost && !local ? selected : entrySource
      const { cut, home, onward } = trigger
      if (
        !source ||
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
      const current = () =>
        stillValid() &&
        input.isCurrent(trigger) &&
        (!matchUnselected || agyDirectLoginRevision() === directLoginRev)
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
        trigger.spentHost ? entryDeadlineAt : triggerResetAt,
        now,
        {
          isCurrent: input.isCurrent,
          handled: readAutomaticAccountSwitchHandledCuts(settings, 'antigravity'),
          reasons,
          accountCount: snapshot.accountCount,
          triggerHop: onwardState.hop,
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
        matchUnselected,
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
        await saveLateAgyCooldowns(waiting, source, home, deps, scanned, matchUnselected).catch(
          (err: unknown) =>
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
