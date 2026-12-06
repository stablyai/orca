import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  nextAutomaticAccountSwitchState,
  readAutomaticAccountSwitchHandledCuts,
  restoreAutomaticAccountSwitchProviderMap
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
import { ANTIGRAVITY_TRANSCRIPT_IMPORT } from '../../antigravity/antigravity-transcript-import'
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
  const handled = readAutomaticAccountSwitchHandledCuts(settings, 'antigravity')
  const eligibleCuts = input.cuts.flatMap((trigger) => {
    const parsed = parseEligibleAgySwitchCut(trigger, after, now, handled, {
      cutId: automaticSwitchCutIdentity(trigger.id, trigger.cut),
      isCurrent: input.isCurrent,
      source: usageLimitCutLaunch(trigger.record.launchedAccount, trigger.cut.fence).accountId,
      sameHome: sameAccountHome(trigger.home, trigger.record.accountHome)
    })
    return parsed ? [parsed] : []
  })
  if (!eligibleCuts.length) {
    return undefined
  }
  const service = deps.service ?? (await getAntigravityAccountService({ runtime: 'host' }))
  const sameSettings = (latest = deps.settings()) =>
    sameAutomaticSwitchSettings('antigravity', settings, latest) &&
    latest.antigravityChatAuth === settings.antigravityChatAuth &&
    latest.nativeChatInheritShellEnvironment === settings.nativeChatInheritShellEnvironment &&
    latest.nativeChatShellEnvironmentVariables === settings.nativeChatShellEnvironmentVariables
  if (!(await service.automaticSelectionReady()) || !sameSettings()) {
    return undefined
  }
  const signIn = antigravityChatSignIn.get().revision
  const environmentRevision = hostShellEnvironmentRevision()
  const cooldowns = settings.accountCooldowns?.antigravity
  const paused = readPausedAccountIds(settings, 'antigravity')
  const hostTarget = { runtime: 'host' as const, wslDistro: null }

  const stillValid = () =>
    settings.automaticAccountSwitching === true &&
    sameSettings() &&
    antigravityChatSignIn.get().revision === signIn &&
    hostShellEnvironmentRevision() === environmentRevision

  const snapshot = await service.runPromptFreeUsageOp(async (readDeps) =>
    readAgySwitchBackups(await readDeps.store.read(), readDeps.parseCredential, paused, now)
  )
  if (!snapshot || !stillValid()) {
    return undefined
  }
  const env = await deps.launchEnvironment(settings)
  if (!stillValid()) {
    return undefined
  }
  const homePath = resolveAntigravityHostHome(env, process.platform)
  const expectedHome = antigravityHostAccountHome(homePath)
  const candidateByGroup = new Map<AgyQuotaGroup, { accountId: string; label: string } | null>()
  const pickCandidate = (group: AgyQuotaGroup) => {
    if (candidateByGroup.has(group)) {
      return candidateByGroup.get(group) ?? undefined
    }
    const found = pickAgySwitchCandidate(
      snapshot.backups,
      cooldowns,
      group,
      hostTarget,
      now,
      STALE_THRESHOLD_MS
    )
    candidateByGroup.set(group, found ?? null)
    return found
  }

  const reasons: AutomaticAccountSwitchSkip[] = []
  for (const { trigger, cutId, source, handle, group } of eligibleCuts) {
    const { cut, home } = trigger
    if (
      source !== snapshot.selectedAccountId ||
      !sameAccountHome(home, expectedHome) ||
      !input.isCurrent(trigger)
    ) {
      continue
    }
    if (!snapshot.backups.length) {
      reasons.push({ cut: trigger, reason: snapshot.noBackupReason })
      continue
    }
    const candidate = pickCandidate(group)
    if (!candidate) {
      reasons.push({ cut: trigger, reason: 'all-cooling-down' })
      continue
    }
    const current = () => stillValid() && input.isCurrent(trigger)
    const store = ANTIGRAVITY_TRANSCRIPT_IMPORT.conversationStore({
      accountHome: home,
      launchEnv: env
    })
    const transcript = store
      ? await ANTIGRAVITY_TRANSCRIPT_IMPORT.findTranscript({
          providerSessionId: handle.nativeId,
          store,
          launchEnv: env,
          workspaceCwd: ''
        })
      : null
    if (!stillValid()) {
      return undefined
    }
    if (!input.isCurrent(trigger)) {
      continue
    }
    if (!transcript) {
      reasons.push({ cut: trigger, reason: 'history-cannot-move' })
      continue
    }
    const { resetAt, handledIds, groupResets } = collectAgyGroupResets(
      eligibleCuts.map((entry) => entry.trigger),
      source,
      group,
      cutId,
      cutCooldownResetAt(cut, now),
      now,
      {
        isCurrent: input.isCurrent,
        launchAccountId: (other) =>
          usageLimitCutLaunch(other.record.launchedAccount, other.cut.fence).accountId,
        cutIdentity: (other) => automaticSwitchCutIdentity(other.id, other.cut)
      }
    )
    return input.commitAtCut(trigger, async () => {
      if (!current() || resetAt <= deps.now()) {
        return undefined
      }
      let recorded: AccountSwitchStatePatch | undefined
      let beforeState: AccountSwitchSettings | undefined
      let releaseWrite: (() => void) | undefined
      let committed = false
      let definiteUnpublished = false
      try {
        const selected = await applyAntigravityAccountSelection(
          deps.runtime,
          service,
          { target: hostTarget, accountId: candidate.accountId },
          {
            source,
            prepare: async () => {
              const nowAtCommit = deps.now()
              const chosen = snapshot.backups.find((b) => b.account.id === candidate.accountId)
              const stillEligible = (at: number) =>
                current() && resetAt > at && chosen && isAgyCredentialSignedIn(chosen.parsed, at)
              if (!stillEligible(nowAtCommit)) {
                return undefined
              }
              beforeState = deps.settings()
              recorded = nextAutomaticAccountSwitchState(
                beforeState,
                'antigravity',
                agyCooldownKey(source, group),
                resetAt,
                handledIds,
                nowAtCommit,
                groupResets
              )
              deps.saveState(recorded)
              settings = deps.settings()
              await deps.flushState()
              const personal = await agySignsInWithPersonalGoogle(homePath)
              return () => {
                if (!personal || !stillEligible(deps.now())) {
                  throw new AntigravitySelectionSuperseded()
                }
                releaseWrite = reserveAntigravityAutomaticLoginWrite()
                if (!releaseWrite) {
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
        const handled = eligibleCuts
          .map((entry) => entry.trigger)
          .filter((entry) => handledSet.has(automaticSwitchCutIdentity(entry.id, entry.cut)))
        const skippedReasons = reasons.filter(
          (entry) => !handledSet.has(automaticSwitchCutIdentity(entry.cut.id, entry.cut.cut))
        )
        return {
          ...trigger,
          movedTo: candidate.label,
          handled,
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
        if (!committed && (!acquiredWrite || definiteUnpublished) && recorded && beforeState) {
          const latest = deps.settings()
          if (latest.accountCooldowns?.antigravity === recorded.accountCooldowns?.antigravity) {
            deps.saveState({
              accountCooldowns: restoreAutomaticAccountSwitchProviderMap(
                latest.accountCooldowns,
                'antigravity',
                beforeState.accountCooldowns?.antigravity
              ),
              automaticAccountSwitchHandledCuts: restoreAutomaticAccountSwitchProviderMap(
                latest.automaticAccountSwitchHandledCuts,
                'antigravity',
                beforeState.automaticAccountSwitchHandledCuts?.antigravity
              )
            })
            await deps.flushState()
          }
        }
      }
    })
  }
  return reasons.length && stillValid() ? { reasons } : undefined
}
