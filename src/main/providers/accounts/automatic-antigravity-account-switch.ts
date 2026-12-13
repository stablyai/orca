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
  recordHandledSwitchCuts,
  restoreAutomaticSwitchStatePatch
} from './automatic-switch-reason'
import { automaticSwitchOutAccountIds, automaticSwitchOutMarker } from './automatic-switch-onward'
import { prepareAgyOnwardCut } from './automatic-switch-onward-cuts'
import {
  agyCutAccount as sourceOf,
  agyCutId as cutIdOf,
  createAgyCandidatePicker,
  persistAgyRejectedAccounts,
  queuedAgyCooldowns,
  readAgySwitchCuts,
  saveLateAgyCooldowns,
  withQueuedAgyCuts
} from './automatic-antigravity-quota-cuts'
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
  const { cuts } = readAgySwitchCuts(input, deps.settings(), deps.now())
  if (!cuts.length) {
    return undefined
  }
  const service = deps.service ?? (await getAntigravityAccountService({ runtime: 'host' }))
  return withQueuedAgyCuts(service, { cuts, isCurrent: input.isCurrent }, async (waiting) => {
    // A preceding selection may have rolled back its tentative cooldowns while this cut waited.
    let settings = deps.settings()
    const now = deps.now()
    const { cuts: eligibleCuts, handled } = readAgySwitchCuts(input, settings, now)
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
    const [signIn, envRev] = [antigravityChatSignIn.get().revision, hostShellEnvironmentRevision()]
    const hostTarget = { runtime: 'host' as const, wslDistro: null }
    const stillValid = () =>
      settings.automaticAccountSwitching === true &&
      sameSettings() &&
      antigravityChatSignIn.get().revision === signIn &&
      hostShellEnvironmentRevision() === envRev

    const snapshot = await service.runPromptFreeUsageOp(async (readDeps) =>
      readAgySwitchBackups(
        await readDeps.store.read(),
        readDeps.parseCredential,
        readPausedAccountIds(settings, 'antigravity'),
        now
      )
    )
    const env = snapshot && stillValid() ? await deps.launchEnvironment(settings) : undefined
    if (!snapshot || !env || !stillValid()) {
      return run.settle()
    }
    const homePath = resolveAntigravityHostHome(env, process.platform)
    const pickCandidate = createAgyCandidatePicker(
      snapshot.backups,
      settings.accountCooldowns?.antigravity,
      hostTarget,
      now,
      STALE_THRESHOLD_MS,
      deps.runtime.getUsageRateLimits(),
      stillValid
    )
    const reasons: AutomaticAccountSwitchSkip[] = []
    const rejected: { id: string; signedOutAt: number }[] = []
    for (const entry of run.due) {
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
      const peek = run.cacheOnly(entry)
      const excludedAccountIds = onward ? automaticSwitchOutAccountIds(handled, cutId) : undefined
      const resolution = snapshot.backups.length
        ? await pickCandidate(group, peek, excludedAccountIds)
        : { reason: snapshot.noBackupReason }
      if (!resolution || !stillValid()) {
        return run.settle()
      }
      if ('rejected' in resolution && resolution.rejected?.length) {
        rejected.push(...resolution.rejected)
      }
      if ('reason' in resolution) {
        // A cache-only retry didn't read the accounts, so the cut stays open for a later sweep.
        const final = !onward && !peek
        if (final && (resolution.reason === 'could-not-check' || resolution.couldNotCheck)) {
          deps.saveState(recordHandledSwitchCuts(deps.settings(), 'antigravity', [cutId]))
          settings = deps.settings()
          await deps.flushState()
        }
        await onwardState.pushReason(resolution.reason)
        continue
      }
      const { candidate } = resolution
      const current = () => stillValid() && input.isCurrent(trigger)
      if (handle) {
        const transcript = await findAntigravitySessionTranscript({
          sessionId: trigger.id,
          providerSessionId: handle.nativeId,
          accountHome: home,
          launchEnv: env
        })
        if (!stillValid()) {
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
        if (!current() || (!onward && resetAt <= deps.now())) {
          return undefined
        }
        let recorded: AccountSwitchStatePatch | undefined
        let beforeState: AccountSwitchSettings | undefined
        let releaseWrite: (() => void) | undefined
        let [committed, definiteUnpublished] = [false, false]
        const chosen = snapshot.backups.find((b) => b.account.id === candidate.accountId)
        const stillEligible = (at: number) =>
          current() &&
          (onward || resetAt > at) &&
          chosen &&
          isAgyCredentialSignedIn(chosen.parsed, at)
        try {
          const selected = await applyAntigravityAccountSelection(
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
                  queuedAgyCooldowns(waiting, source, home, beforeState, at, groupResets)
                )
                deps.saveState(recorded)
                settings = deps.settings()
                await deps.flushState()
                const personal = await agySignsInWithPersonalGoogle(homePath)
                return () => {
                  const ok =
                    personal &&
                    stillEligible(deps.now()) &&
                    Boolean((releaseWrite = reserveAntigravityAutomaticLoginWrite()))
                  if (!ok) {
                    throw new AntigravitySelectionSuperseded()
                  }
                }
              }
            }
          )
          committed = selected?.activeAccountId === candidate.accountId
          if (!committed) {
            return undefined
          }
          const handledSet = new Set(handledIds)
          const skippedReasons = reasons.filter((e) => !handledSet.has(cutIdOf(e.cut)))
          return {
            ...trigger,
            ...onwardState.movedMeta,
            movedTo: candidate.label,
            handled: onward
              ? [trigger]
              : eligibleCuts.map((e) => e.trigger).filter((e) => handledSet.has(cutIdOf(e))),
            ...(skippedReasons.length ? { skippedReasons } : {})
          }
        } catch (error) {
          definiteUnpublished = isDefinitePrePublishFailure(error)
          if (!run.swallows(error, definiteUnpublished && !releaseWrite)) {
            throw error
          }
          return undefined
        } finally {
          releaseWrite?.()
          const patch =
            !committed && (!releaseWrite || definiteUnpublished) && recorded && beforeState
              ? restoreAutomaticSwitchStatePatch(
                  deps.settings(),
                  beforeState,
                  recorded,
                  'antigravity'
                )
              : null
          if (patch) {
            deps.saveState(patch)
            await deps.flushState()
          }
        }
      })
      if (outcome) {
        // Selection already committed, so its normal pane move must still run on a save failure.
        await saveLateAgyCooldowns(waiting, source, home, deps).catch((error: unknown) => {
          console.warn('[runtime] could not persist concurrent Antigravity quota resets', error)
        })
      }
      await persistAgyRejectedAccounts(service, rejected)
      return run.end(outcome, entry, reasons)
    }
    await persistAgyRejectedAccounts(service, rejected)
    return run.settle(reasons.length && stillValid() ? { reasons } : undefined)
  })
}
