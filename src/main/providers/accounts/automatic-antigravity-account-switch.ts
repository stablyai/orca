import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot
} from '#shared/settings/host-owned-settings'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import { readAgySwitchBackups } from '../../antigravity/accounts/agy-quota-group'
import { antigravityChatSignIn } from '../../antigravity/chat/antigravity-chat-account'
import { antigravitySignInHoldsNativeLogin } from '../../antigravity/chat/antigravity-chat-sign-in'
import { findAntigravitySessionTranscript } from '../../antigravity/transcripts/antigravity-transcript-import'
import { getAntigravityAccountService } from '../../antigravity/accounts/native-account-host'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { supportsInactiveAntigravityUsageOnPlatform } from '../../rate-limits/providers/antigravity/antigravity-usage-command'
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
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSkip,
  HostAutomaticAccountSwitchRequest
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
    let now = deps.now()
    const eligibleCuts = quotaCuts
      .readAgySwitchCuts(input, settings, now)
      .cuts.filter((e) => !e.trigger.cut.switchOnly || !agyStopped(service, e.cutId))
    if (!eligibleCuts.length) {
      return input.stop?.('person_or_newer_work')
    }
    const sameSettings = (latest = deps.settings()) =>
      !antigravitySignInHoldsNativeLogin() &&
      sameAutomaticSwitchSettings('antigravity', settings, latest) &&
      latest.antigravityChatAuth === settings.antigravityChatAuth &&
      latest.nativeChatInheritShellEnvironment === settings.nativeChatInheritShellEnvironment &&
      latest.nativeChatShellEnvironmentVariables === settings.nativeChatShellEnvironmentVariables
    const run = await openAgyAttempt(service, input.isCurrent, eligibleCuts, deps.now, sameSettings)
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
    let timedOut = false
    const bound = <T>(p: Promise<T>) =>
      boundedSwitchAwait(p, deadlineAt, deps.now).catch((e: unknown) => {
        timedOut = e === SWITCH_BOUNDED_TIMEOUT
        return timedOut ? input.stop?.('timeout') : Promise.reject(e)
      })
    const readSnapshot = () => bound(readSwitchSnapshot(service, settings, deps.now))
    const initial = await readSnapshot()
    const env = initial && stillValid() ? await bound(deps.launchEnvironment(settings)) : undefined
    if (!initial || !env || !stillValid()) {
      return run.settle(input.stop?.(!initial || !env ? 'could-not-check' : 'person_or_newer_work'))
    }
    let snapshot = initial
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
    const picker = (state: NonNullable<typeof snapshot>) =>
      quotaCuts.createAgyCandidatePicker(
        state.backups,
        settings,
        hostTarget,
        now,
        STALE_THRESHOLD_MS,
        stillValid
      )
    let pickCandidate = picker(snapshot)
    let reread: AutomaticAccountSwitchResult['reread']
    const reasons: AutomaticAccountSwitchSkip[] = []
    const stops: string[] = []
    const selected = snapshot.selectedAccountId
    const saveStops = async () => {
      if (stops.length && stillValid()) {
        settings = await recordAgySwitchOnlyStops(stops, selected, deadlineAt, service, deps)
      }
    }
    const local = run.due.some(
      ({ source, trigger }) =>
        source === selected && sameAccountHome(trigger.home, hostHome) && input.isCurrent(trigger)
    )
    for (const entry of run.due) {
      const entryDeadlineAt = deps.now() + SWITCH_LOCAL_OP_TIMEOUT_MS
      const { trigger, cutId, handle, group } = entry
      const source = trigger.spentHost && !local ? selected : entry.source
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
      const current = () => stillValid() && input.isCurrent(trigger)
      const search = () =>
        snapshot.backups.length
          ? pickCandidate(group, visited)
          : { reason: snapshot.noBackupReason }
      let resolution = onwardState.exhausted ? { reason: 'no-other-account' as const } : search()
      const checked = await recheckBlockedAccounts(
        resolution,
        trigger,
        !!reread || run.cacheOnly(entry),
        current,
        deadlineAt,
        service,
        deps
      )
      if (checked) {
        const { accountCooldowns, accountFallbackCooldowns } = deps.settings()
        settings = { ...settings, accountCooldowns, accountFallbackCooldowns }
        const latest = await readSnapshot()
        const snapshotStillApplies = () => (latest ? latest.selectedAccountId === source : timedOut)
        if (!current() || !snapshotStillApplies()) {
          return run.settle(input.stop?.('person_or_newer_work'))
        }
        if (latest) {
          snapshot = latest
          now = deps.now()
          pickCandidate = picker(snapshot)
          resolution = search()
          reread = classifyReread(checked.ok, resolution)
        } else {
          // Keep the first answer when the account queue outlasts the deadline.
          reread = 'timeout'
        }
      }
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
      return run.end(outcome, entry, reasons, reread)
    }
    await saveStops()
    if (reasons.length && !stillValid()) {
      return run.settle(input.stop?.('person_or_newer_work'))
    }
    input.stop?.('source_unknown')
    return run.settle(reasons.length ? { reasons, reread } : undefined)
  })
}

function readSwitchSnapshot(
  service: Awaited<ReturnType<typeof getAntigravityAccountService>>,
  settings: AccountSwitchSettings,
  now: () => number
) {
  return service.runPromptFreeUsageOp(async ({ store, parseCredential }) =>
    readAgySwitchBackups(
      await store.read(),
      parseCredential,
      readPausedAccountIds(settings, 'antigravity'),
      now()
    )
  )
}

async function recheckBlockedAccounts(
  first: quotaCuts.AgySwitchCandidateResolution | { reason: string } | undefined,
  trigger: HostAutomaticAccountSwitchRequest['cuts'][number],
  cacheOnly: boolean,
  current: () => boolean,
  deadlineAt: number,
  service: Awaited<ReturnType<typeof getAntigravityAccountService>>,
  deps: Parameters<typeof switchAntigravityAfterLimit>[1]
) {
  if (
    !supportsInactiveAntigravityUsageOnPlatform(process.platform, true) ||
    trigger.onward ||
    trigger.cut.switchOnly ||
    cacheOnly ||
    !first ||
    !('unread' in first) ||
    !first.unread.size ||
    !current()
  ) {
    return undefined
  }
  const until = Math.min(deadlineAt, deps.now() + 10_000)
  const wait = until - deps.now()
  let done = false
  const pending =
    wait > 0 &&
    deps.runtime.getUsageRateLimits()?.readOtherAccounts('antigravity', first.unread, {
      enough: first.enough,
      switchEnded: () => service.serializeAutomaticSwitch(async () => {}),
      expired: () => done || deps.now() >= until || !current()
    })
  if (!pending) {
    return undefined
  }
  const read = await withTimeoutResult(
    pending.catch(() => {}),
    wait
  )
  done = true
  return read
}

function classifyReread(
  finished: boolean,
  next: quotaCuts.AgySwitchCandidateResolution | { reason: string } | undefined
) {
  return !finished ? 'timeout' : next && 'candidate' in next ? 'helped' : 'no_help'
}
