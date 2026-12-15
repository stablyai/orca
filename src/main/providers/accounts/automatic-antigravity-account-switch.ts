import {
  cutCooldownResetAt,
  nextAutomaticAccountSwitchState
} from '../../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import {
  agyCooldownKey,
  collectAgyGroupResets,
  isAgyCredentialSignedIn,
  readAgySwitchBackups
} from '../../antigravity/agy-quota-group'
import { antigravityChatSignIn } from '../../antigravity/antigravity-chat-account'
import {
  antigravitySignInHoldsNativeLogin,
  reserveAntigravityAutomaticLoginWrite
} from '../../antigravity/antigravity-chat-sign-in'
import { findAntigravitySessionTranscript } from '../../antigravity/antigravity-transcript-import'
import { getAntigravityAccountService } from '../../antigravity/native-account-host'
import {
  AntigravitySelectionSuperseded,
  isDefinitePrePublishFailure
} from '../../antigravity/native-account-selection-commit'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import {
  agySignsInWithPersonalGoogle,
  antigravityHostAccountHome
} from '../../antigravity/antigravity-host-acp'
import { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import { hostShellEnvironmentRevision } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings,
  type AccountSwitchStatePatch
} from './automatic-account-switch'
import {
  automaticSwitchOutMarker,
  boundedSwitchAwait,
  SWITCH_BOUNDED_TIMEOUT,
  SWITCH_LOCAL_OP_TIMEOUT_MS
} from './automatic-switch-onward'
import { prepareAgyOnwardCut } from './automatic-switch-onward-cuts'
import * as quotaCuts from './automatic-antigravity-quota-cuts'
const { agyCutAccount: sourceOf, agyCutId: cutIdOf } = quotaCuts
import { openAgyAttempt } from './automatic-antigravity-switch-deferral'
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
    const { cuts: eligibleCuts, handled } = quotaCuts.readAgySwitchCuts(input, settings, now)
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
      const onwardState = await prepareAgyOnwardCut(
        { trigger, cutId, source, handled, snapshot, service, stillValid },
        deps,
        () => (settings = deps.settings()),
        reasons
      )
      if (onwardState.skip) {
        continue
      }
      const resolution = onwardState.exhausted
        ? { reason: 'no-other-account' as const }
        : snapshot.backups.length
          ? pickCandidate(group)
          : { reason: snapshot.noBackupReason }
      if (!resolution || !stillValid()) {
        return run.settle()
      }
      if ('reason' in resolution) {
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
        if (
          !input.isCurrent(trigger) ||
          (!transcript && (await onwardState.pushReason('history-cannot-move'), true))
        ) {
          continue
        }
      }
      const { resetAt, handledIds, groupResets } = onward
        ? {
            resetAt: 0,
            handledIds: [automaticSwitchOutMarker(cutId, source)],
            groupResets: undefined
          }
        : collectAgyGroupResets(
            eligibleCuts.map((e) => e.trigger),
            source,
            group,
            cutId,
            cutCooldownResetAt(cut, now),
            now,
            { isCurrent: input.isCurrent, launchAccountId: sourceOf, cutIdentity: cutIdOf }
          )
      const outcome = await input.commitAtCut(trigger, async () => {
        if (!current() || (!onward && resetAt <= deps.now()) || deps.now() >= entryDeadlineAt) {
          return undefined
        }
        let recorded: AccountSwitchStatePatch | undefined
        let beforeState: AccountSwitchSettings | undefined
        let releaseWrite: (() => void) | undefined
        let [committed, definiteUnpublished, settled] = [false, false, false]
        const chosen = snapshot.backups.find((b) => b.account.id === candidate.accountId)
        const stillEligible = (at: number) =>
          current() &&
          at < entryDeadlineAt &&
          (onward || resetAt > at) &&
          chosen &&
          isAgyCredentialSignedIn(chosen.parsed, at)
        let selectP: ReturnType<typeof applyAntigravityAccountSelection> | undefined
        try {
          selectP = applyAntigravityAccountSelection(
            deps.runtime,
            service,
            { target: hostTarget, accountId: candidate.accountId, movesRunningSessions: true },
            {
              source,
              prepare: async () => {
                const at = deps.now()
                if (!stillEligible(at)) {
                  return undefined
                }
                beforeState = deps.settings()
                recorded = nextAutomaticAccountSwitchState(
                  beforeState,
                  'antigravity',
                  onward ? undefined : agyCooldownKey(source, group),
                  resetAt,
                  handledIds,
                  at,
                  quotaCuts.queuedAgyCooldowns(waiting, source, home, beforeState, at, groupResets)
                )
                deps.saveState(recorded)
                settings = deps.settings()
                await deps.flushState()
                const personal = await agySignsInWithPersonalGoogle(homePath)
                return () => {
                  if (
                    !personal ||
                    !stillEligible(deps.now()) ||
                    !(releaseWrite = reserveAntigravityAutomaticLoginWrite())
                  ) {
                    throw new AntigravitySelectionSuperseded()
                  }
                }
              }
            }
          )
          const selected = await boundedSwitchAwait(selectP, entryDeadlineAt, deps.now)
          settled = true
          committed = selected?.activeAccountId === candidate.accountId
          return committed
            ? quotaCuts.buildAgySwitchOutcome(
                trigger,
                candidate.label,
                handledIds,
                reasons,
                eligibleCuts,
                onward ? onwardState : undefined
              )
            : undefined
        } catch (error) {
          if (error === SWITCH_BOUNDED_TIMEOUT) {
            quotaCuts.settleAgyTimedOutSelect(
              selectP,
              candidate.accountId,
              () => ({ beforeState, recorded, releaseWrite }),
              isDefinitePrePublishFailure,
              deps
            )
            return undefined
          }
          settled = true
          definiteUnpublished = isDefinitePrePublishFailure(error)
          if (!run.swallows(error, definiteUnpublished && !releaseWrite)) {
            throw error
          }
          return undefined
        } finally {
          if (settled) {
            releaseWrite?.()
          }
          await quotaCuts.restoreAgySwitchOnFailure(
            deps,
            beforeState,
            recorded,
            settled && !committed && (!releaseWrite || definiteUnpublished)
          )
        }
      })
      if (outcome) {
        // Selection already committed, so its normal pane move must still run on a save failure.
        await quotaCuts
          .saveLateAgyCooldowns(waiting, source, home, deps)
          .catch((err: unknown) =>
            console.warn('[runtime] could not persist concurrent Antigravity quota resets', err)
          )
      }
      return run.end(outcome, entry, reasons)
    }
    return run.settle(reasons.length && stillValid() ? { reasons } : undefined)
  })
}
