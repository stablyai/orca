import {
  cutCooldownResetAt,
  mergeAutomaticAccountSwitchHandledCuts,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot
} from '../../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { readAgySwitchBackups } from '../../antigravity/agy-quota-group'
import { antigravityChatSignIn } from '../../antigravity/antigravity-chat-account'
import { antigravitySignInHoldsNativeLogin } from '../../antigravity/antigravity-chat-sign-in'
import { findAntigravitySessionTranscript } from '../../antigravity/antigravity-transcript-import'
import { getAntigravityAccountService } from '../../antigravity/native-account-host'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { antigravityHostAccountHome } from '../../antigravity/antigravity-host-acp'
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
import * as quotaCuts from './automatic-antigravity-quota-cuts'
import { openAgyAttempt } from './automatic-antigravity-switch-deferral'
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

export type { AutomaticAccountSwitchResult, HostAutomaticAccountSwitchRequest }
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
    return undefined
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
      return undefined
    }
    const sameSettings = (latest = deps.settings()) =>
      !antigravitySignInHoldsNativeLogin() &&
      sameAutomaticSwitchSettings('antigravity', settings, latest) &&
      latest.antigravityChatAuth === settings.antigravityChatAuth &&
      latest.nativeChatInheritShellEnvironment === settings.nativeChatInheritShellEnvironment &&
      latest.nativeChatShellEnvironmentVariables === settings.nativeChatShellEnvironmentVariables
    const run = await openAgyAttempt(service, input.isCurrent, eligibleCuts, deps.now, sameSettings)
    if ('result' in run) {
      return run.result
    }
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
        e === SWITCH_BOUNDED_TIMEOUT ? undefined : Promise.reject(e)
      )
    const snapshot = await bound(
      service.runPromptFreeUsageOp(async ({ store, parseCredential }) =>
        readAgySwitchBackups(
          await store.read(),
          parseCredential,
          readPausedAccountIds(settings, 'antigravity'),
          now
        )
      )
    )
    const env = snapshot && stillValid() ? await bound(deps.launchEnvironment(settings)) : undefined
    if (!snapshot || !env || !stillValid()) {
      return run.settle()
    }
    const homePath = resolveAntigravityHostHome(env, process.platform)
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
        !sameAccountHome(home, antigravityHostAccountHome(homePath)) ||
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
        return run.settle()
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
        return run.settle()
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
      if (handle) {
        const transcript = await bound(
          findAntigravitySessionTranscript({
            sessionId: trigger.id,
            providerSessionId: handle.nativeId,
            accountHome: home,
            launchEnv: env
          })
        )
        if (transcript === undefined || !stillValid()) {
          return run.settle()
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
        return run.settle()
      }
      const triggerResetAt = onward
        ? onward.cause === 'quota'
          ? cutCooldownResetAt({ resetsAt: onward.resetsAt, turnEndedAt: onward.signedOutAt }, now)
          : 0
        : cut.switchOnly
          ? 0
          : cutCooldownResetAt(cut, now)
      const { resetAt, handledHops, walkIds, groupResets } = collectAgyGroupResets(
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
        resetAt,
        handledHops,
        walkIds,
        groupResets,
        eligibleCuts,
        reasons,
        onwardMeta: onward ? onwardState : undefined,
        waiting,
        homePath,
        entryDeadlineAt,
        current,
        swallows: run.swallows,
        service,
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
    return run.settle(reasons.length && stillValid() ? { reasons } : undefined)
  })
}

async function saveLateAgyCooldowns(
  waiting: Parameters<typeof quotaCuts.queuedAgyChanges>[0],
  source: string,
  home: HostAutomaticAccountSwitchRequest['cuts'][number]['home'],
  deps: Parameters<typeof switchAntigravityAfterLimit>[1],
  scanned: Set<quotaCuts.QueuedCuts>
): Promise<void> {
  const deadline = deps.now() + SWITCH_LOCAL_OP_TIMEOUT_MS
  while (scanned.size < waiting.size && deps.now() < deadline) {
    const settings = deps.settings()
    const now = deps.now()
    const { resets, walkUpdates } = quotaCuts.queuedAgyChanges(
      waiting,
      source,
      home,
      settings,
      now,
      scanned
    )
    if (!Object.keys(resets).length && !walkUpdates.length) {
      return
    }
    deps.saveState({
      ...(Object.keys(resets).length && {
        accountCooldowns: {
          ...settings.accountCooldowns,
          antigravity: { ...settings.accountCooldowns?.antigravity, ...resets }
        }
      }),
      ...(walkUpdates.length && {
        automaticAccountSwitchHandledCuts: {
          ...settings.automaticAccountSwitchHandledCuts,
          antigravity: mergeAutomaticAccountSwitchHandledCuts(
            readAutomaticAccountSwitchHandledCuts(settings, 'antigravity'),
            quotaCuts.agyWalkBatch(walkUpdates, source)
          )
        }
      })
    })
    await boundedSwitchAwait(deps.flushState(), deadline, deps.now)
  }
}
