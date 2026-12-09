import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  nextAutomaticAccountSwitchState,
  readAutomaticAccountSwitchHandledCuts
} from '../../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import {
  agyCooldownKey,
  collectAgyGroupResets,
  isAgyCredentialSignedIn,
  parseEligibleAgySwitchCut,
  pickAgySwitchCandidate,
  readAgySwitchBackups,
  type AgyQuotaGroup
} from '../../antigravity/agy-quota-group'
import { antigravityChatSignIn } from '../../antigravity/antigravity-chat-account'
import {
  antigravitySignInHoldsNativeLogin,
  reserveAntigravityAutomaticLoginWrite
} from '../../antigravity/antigravity-chat-sign-in'
import { savedChatAuthIsPersonal } from '../../antigravity/antigravity-chat-route'
import { findAntigravitySessionTranscript } from '../../antigravity/antigravity-transcript-import'
import { getAntigravityAccountService } from '../../antigravity/native-account-host'
import {
  AntigravitySelectionSuperseded,
  isDefinitePrePublishFailure
} from '../../antigravity/native-account-selection-commit'
import {
  usageLimitCutLaunch,
  sameAccountHome
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import {
  agySignsInWithPersonalGoogle,
  antigravityHostAccountHome
} from '../../antigravity/antigravity-host-acp'
import { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import { hostShellEnvironmentRevision } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  automaticSwitchCutIdentity,
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings,
  type AccountSwitchStatePatch
} from './automatic-account-switch'
import { restoreAutomaticSwitchStatePatch } from './automatic-switch-reason'
import { automaticSwitchOutMarker } from './automatic-switch-onward'
import { prepareAgyOnwardCut } from './automatic-switch-onward-cuts'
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
  let settings = deps.settings()
  const now = deps.now()
  const after = automaticAccountSwitchAfter(settings, 'antigravity')
  if (
    after >= now ||
    !savedChatAuthIsPersonal(settings.antigravityChatAuth) ||
    antigravitySignInHoldsNativeLogin()
  ) {
    return undefined
  }
  const cutIdOf = (t: HostAutomaticAccountSwitchRequest['cuts'][number]) =>
    automaticSwitchCutIdentity(t.id, t.cut)
  const sourceOf = (t: HostAutomaticAccountSwitchRequest['cuts'][number]) =>
    t.record
      ? usageLimitCutLaunch(t.record.launchedAccount, t.cut.fence).accountId
      : t.launchedAccountId
  const handled = readAutomaticAccountSwitchHandledCuts(settings, 'antigravity')
  const eligibleCuts = input.cuts.flatMap((trigger) => {
    const parsed =
      trigger.record || trigger.subject?.kind === 'terminal'
        ? parseEligibleAgySwitchCut(trigger, after, now, handled, {
            cutId: cutIdOf(trigger),
            isCurrent: input.isCurrent,
            source: trigger.onward?.accountId ?? sourceOf(trigger),
            sameHome: !trigger.record || sameAccountHome(trigger.home, trigger.record.accountHome)
          })
        : null
    return parsed ? [parsed] : []
  })
  if (!eligibleCuts.length) {
    return undefined
  }
  const service = deps.service ?? (await getAntigravityAccountService({ runtime: 'host' }))
  const sameSettings = (latest = deps.settings()) =>
    !antigravitySignInHoldsNativeLogin() &&
    sameAutomaticSwitchSettings('antigravity', settings, latest) &&
    latest.antigravityChatAuth === settings.antigravityChatAuth &&
    latest.nativeChatInheritShellEnvironment === settings.nativeChatInheritShellEnvironment &&
    latest.nativeChatShellEnvironmentVariables === settings.nativeChatShellEnvironmentVariables
  return service.serializeAutomaticSwitch(async () => {
    if (!(await service.automaticSelectionReady()) || !sameSettings()) {
      return undefined
    }
    const signIn = antigravityChatSignIn.get().revision
    const envRev = hostShellEnvironmentRevision()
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
      return undefined
    }
    const homePath = resolveAntigravityHostHome(env, process.platform)
    const candidateByGroup = new Map<AgyQuotaGroup, { accountId: string; label: string } | null>()
    const pickCandidate = (group: AgyQuotaGroup) => {
      if (!candidateByGroup.has(group)) {
        const picked = pickAgySwitchCandidate(
          snapshot.backups,
          settings.accountCooldowns?.antigravity,
          group,
          hostTarget,
          now,
          STALE_THRESHOLD_MS
        )
        candidateByGroup.set(group, picked ?? null)
      }
      return candidateByGroup.get(group) ?? undefined
    }

    const reasons: AutomaticAccountSwitchSkip[] = []
    for (const { trigger, cutId, source, handle, group } of eligibleCuts) {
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
      const candidate = snapshot.backups.length ? pickCandidate(group) : undefined
      if (!candidate) {
        await onwardState.pushReason(
          snapshot.backups.length ? 'all-cooling-down' : snapshot.noBackupReason
        )
        continue
      }
      const current = () => stillValid() && input.isCurrent(trigger)
      if (handle) {
        const transcript = await findAntigravitySessionTranscript({
          sessionId: trigger.id,
          providerSessionId: handle.nativeId,
          accountHome: home,
          launchEnv: env
        })
        if (!stillValid()) {
          return undefined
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
      return input.commitAtCut(trigger, async () => {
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
                if (!stillEligible(deps.now())) {
                  return undefined
                }
                beforeState = deps.settings()
                recorded = nextAutomaticAccountSwitchState(
                  beforeState,
                  'antigravity',
                  onward ? undefined : agyCooldownKey(source, group),
                  resetAt,
                  handledIds,
                  deps.now(),
                  groupResets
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
          committed = selected?.activeAccountId === candidate.accountId
          if (!committed) {
            return undefined
          }
          const handledSet = new Set(handledIds)
          const skippedReasons = reasons.filter((e) => !handledSet.has(cutIdOf(e.cut)))
          return {
            ...trigger,
            ...(onward ? { movedFrom: onwardState.label, hop: onwardState.hop } : {}),
            movedTo: candidate.label,
            handled: onward
              ? [trigger]
              : eligibleCuts.map((e) => e.trigger).filter((e) => handledSet.has(cutIdOf(e))),
            ...(skippedReasons.length ? { skippedReasons } : {})
          }
        } catch (error) {
          definiteUnpublished = isDefinitePrePublishFailure(error)
          if (!(error instanceof AntigravitySelectionSuperseded)) {
            throw error
          }
          return undefined
        } finally {
          const acquiredWrite = Boolean(releaseWrite)
          releaseWrite?.()
          const patch =
            !committed && (!acquiredWrite || definiteUnpublished) && recorded && beforeState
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
    }
    return reasons.length && stillValid() ? { reasons } : undefined
  })
}
