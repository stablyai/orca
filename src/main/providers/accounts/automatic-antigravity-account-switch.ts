import { accountSwitchCandidates } from '../../../shared/agent-accounts/account-tier-order'
import { normalizeProviderAccountOrder } from '../../../shared/agent-accounts/provider-account-order'
import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  nextAutomaticAccountSwitchState,
  readAutomaticAccountSwitchHandledCuts,
  restoreAutomaticAccountSwitchProviderMap,
  type AutomaticAccountSwitchProvider
} from '../../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import {
  agyCooldownKey,
  collectAgyGroupResets,
  isAgyCredentialSignedIn,
  parseEligibleAgySwitchCut,
  pickAgySwitchCandidate,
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
import type { AntigravityAccountVault } from '../../antigravity/native-account-store'
import { antigravityOAuthGrant } from '../../antigravity/native-account-usage-schema'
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
  type AccountSwitchStatePatch,
  type AutomaticAccountSwitchResult,
  type AutomaticAccountSwitchRequest
} from './automatic-account-switch'

export type HostAutomaticAccountSwitchRequest = Omit<AutomaticAccountSwitchRequest, 'provider'> & {
  provider: AutomaticAccountSwitchProvider
  hostId: string
}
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
  const sameSettings = () => sameAutomaticSwitchSettings('antigravity', settings, deps.settings())
  if (!(await service.automaticSelectionReady()) || !sameSettings()) {
    return undefined
  }
  const signIn = antigravityChatSignIn.get().revision
  const environmentRevision = hostShellEnvironmentRevision()
  const cooldowns = settings.accountCooldowns?.antigravity
  const paused = readPausedAccountIds(settings, 'antigravity')
  const tiers = settings.providerAccountTiers?.antigravity
  const tierPolicy = tiers
    ? { tiers, reserveAllowed: settings.reserveAllowed?.antigravity === true }
    : undefined
  const hostTarget = { runtime: 'host' as const, wslDistro: null }

  const stillValid = () =>
    settings.automaticAccountSwitching === true &&
    sameSettings() &&
    antigravityChatSignIn.get().revision === signIn &&
    hostShellEnvironmentRevision() === environmentRevision

  const snapshot = await service.runPromptFreeUsageOp(async (readDeps) => {
    const vault = await readDeps.store.read()
    const sourceAccount =
      !vault.pendingAutomaticSelection && vault.selectedAccountId && vault.accounts.length > 1
        ? vault.accounts.find((account) => account.id === vault.selectedAccountId)
        : undefined
    if (!sourceAccount) {
      return undefined
    }
    let sourceGrant: string | undefined
    try {
      sourceGrant = antigravityOAuthGrant(readDeps.parseCredential(sourceAccount.credentials))
    } catch {
      return undefined
    }
    const ordered = normalizeProviderAccountOrder(vault.accounts, vault.accountOrder)
    const backups: {
      account: AntigravityAccountVault['accounts'][number]
      parsed: ReturnType<typeof readDeps.parseCredential>
    }[] = []
    for (const account of accountSwitchCandidates(ordered, vault.selectedAccountId, tiers)) {
      const same = Boolean(sourceAccount.subject && sourceAccount.subject === account.subject)
      if (paused.has(account.id) || same) {
        continue
      }
      try {
        const parsed = readDeps.parseCredential(account.credentials)
        const grant = antigravityOAuthGrant(parsed)
        if (
          isAgyCredentialSignedIn(parsed, now) &&
          !(sourceGrant && grant && sourceGrant === grant)
        ) {
          backups.push({ account, parsed })
        }
      } catch {}
    }
    return backups.length > 0 ? { selectedAccountId: vault.selectedAccountId!, backups } : undefined
  })
  if (!snapshot || !stillValid()) {
    return undefined
  }
  const env = await deps.launchEnvironment(settings)
  if (!stillValid()) {
    return undefined
  }
  const homePath = resolveAntigravityHostHome(env, process.platform)
  const expectedHome = antigravityHostAccountHome(homePath)
  const candidateByGroup = new Map<
    AgyQuotaGroup,
    NonNullable<ReturnType<typeof pickAgySwitchCandidate>> | null
  >()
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
      STALE_THRESHOLD_MS,
      tierPolicy
    )
    candidateByGroup.set(group, found ?? null)
    return found
  }

  for (const { trigger, cutId, source, handle, group } of eligibleCuts) {
    const { cut, home } = trigger
    if (
      source !== snapshot.selectedAccountId ||
      !sameAccountHome(home, expectedHome) ||
      !input.isCurrent(trigger)
    ) {
      continue
    }
    const candidate = pickCandidate(group)
    if (!candidate) {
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
    if (!transcript || !current()) {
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
        return committed
          ? {
              ...trigger,
              movedTo: candidate.label,
              ...(candidate.reserveCrunch ? { reserveCrunch: true } : {})
            }
          : undefined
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
  return undefined
}
