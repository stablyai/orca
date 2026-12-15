import {
  normalizeProviderAccountOrder,
  type OrderedAccountProvider
} from '../../../shared/agent-accounts/provider-account-order'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { isAgyCredentialSignedIn, readAgySwitchBackups } from '../../antigravity/agy-quota-group'
import { savedChatAuthIsPersonal } from '../../antigravity/antigravity-chat-route'
import {
  antigravitySignInHoldsNativeLogin,
  reserveAntigravityAutomaticLoginWrite
} from '../../antigravity/antigravity-chat-sign-in'
import { agySignsInWithPersonalGoogle } from '../../antigravity/antigravity-host-acp'
import { getAntigravityAccountService } from '../../antigravity/native-account-host'
import { AntigravitySelectionSuperseded } from '../../antigravity/native-account-selection-commit'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import { MANAGED_ACCOUNT_LANES, sameAutomaticSwitchSettings } from './automatic-account-switch'
import { resolveAgySwitchCandidate } from './automatic-antigravity-quota-cuts'
import { boundedSwitchAwait, SWITCH_LOCAL_OP_TIMEOUT_MS } from './automatic-switch-onward'
import { hostSelectionId } from './host-account-mutation-queue'
import { resolveNextHostAccount } from './next-account-resolution'
import { claudeRecoveryLogin } from './next-account-sign-in'
import type { AutomaticAccountRecoveryDeps } from './automatic-account-recovery'

const isHigher = (ids: readonly string[], candidateId: string | undefined, currentIdx: number) => {
  const idx = candidateId ? ids.indexOf(candidateId) : -1
  return idx !== -1 && idx < currentIdx
}

export async function recoverManagedHostAccount(
  provider: OrderedAccountProvider,
  deps: AutomaticAccountRecoveryDeps,
  now: () => number
): Promise<void> {
  const selection = deps.hostAccountSelection(provider)
  const settings = deps.settings()
  const lane = MANAGED_ACCOUNT_LANES[provider]
  const currentId = hostSelectionId(provider, settings)
  const roster = lane.accounts(settings) ?? []
  const orderedIds = normalizeProviderAccountOrder(
    roster,
    settings.providerAccountOrder?.[provider]
  ).map((a) => a.id)
  const currentIndex = currentId ? orderedIds.indexOf(currentId) : -1
  const launchEnv = deps.launchEnv(provider, settings)
  if (
    !selection?.accountMutationIdle() ||
    currentIndex <= 0 ||
    (provider === 'claude' && CLAUDE_NON_SUBSCRIPTION_ENV.some((n) => launchEnv[n]?.trim()))
  ) {
    return
  }
  const launch = await deps.hostLaunchHome(provider)
  if (!launch || !isLegacyAgentSessionAccountHome(launch)) {
    return
  }
  const deadlineAt = now() + SWITCH_LOCAL_OP_TIMEOUT_MS
  const active = roster.find((a) => a.id === currentId)
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const covered =
    active && router && !('managedHomePath' in active)
      ? (await boundedSwitchAwait(claudeRecoveryLogin(router, launchEnv)(active), deadlineAt, now))
          .covered
      : false
  const res = await boundedSwitchAwait(
    resolveNextHostAccount({
      provider,
      settings: deps.settings(),
      observations: deps.rateLimits()?.cachedAccountUsage(provider, true),
      cooldowns: deps.settings().accountCooldowns?.[provider],
      launchEnv,
      activeAccount: { id: currentId, home: launch.path, coveredBySystemDefault: covered },
      affectedChats: [],
      skipHistoryCheck: true,
      now: now()
    }),
    deadlineAt,
    now
  )
  const candidateId = 'candidate' in res ? res.candidate.id : undefined
  if (!candidateId || !isHigher(orderedIds, candidateId, currentIndex)) {
    return
  }
  const superseded = new Error('Host account recovery superseded')
  const selectP = selection.selectHostAccountIfIdle(candidateId, (stillIdle) => {
    const latest = deps.settings()
    if (
      !stillIdle() ||
      latest.automaticAccountSwitching !== true ||
      !sameAutomaticSwitchSettings(provider, settings, latest, lane) ||
      hostSelectionId(provider, latest) !== currentId
    ) {
      throw superseded
    }
  })
  const moved = selectP
    ? await boundedSwitchAwait(selectP, deadlineAt, now).catch((err: unknown) => {
        if (err !== superseded) {
          throw err
        }
        return undefined
      })
    : undefined
  if (moved?.activeAccountId === candidateId && provider === 'claude') {
    deps.onAutomaticClaudeAccountSelected?.()
  }
}

export async function recoverAntigravityHostAccount(
  deps: AutomaticAccountRecoveryDeps,
  now: () => number
): Promise<void> {
  const agy = deps.agy
  const canRecover = () => {
    const s = deps.settings()
    return (
      s.automaticAccountSwitching === true &&
      !antigravitySignInHoldsNativeLogin() &&
      savedChatAuthIsPersonal(s.antigravityChatAuth)
    )
  }
  if (!agy || !(await agy.ready()) || !canRecover()) {
    return
  }
  const hostTarget = { runtime: 'host' as const, wslDistro: null }
  const service = await getAntigravityAccountService({ runtime: 'host' })
  await service.serializeAutomaticSwitch(async () => {
    const latest = deps.settings()
    const at = now()
    if (!canRecover()) {
      return
    }
    const snapshot = await service.runPromptFreeUsageOp(async ({ store, parseCredential }) => {
      const vault = await store.read()
      const b = readAgySwitchBackups(
        vault,
        parseCredential,
        readPausedAccountIds(latest, 'antigravity'),
        at
      )
      return b
        ? {
            ...b,
            orderedIds: normalizeProviderAccountOrder(vault.accounts, vault.accountOrder).map(
              (a) => a.id
            )
          }
        : undefined
    })
    const currentIndex = snapshot ? snapshot.orderedIds.indexOf(snapshot.selectedAccountId) : -1
    if (!snapshot?.backups.length || currentIndex <= 0) {
      return
    }
    const res = resolveAgySwitchCandidate(
      snapshot.backups,
      latest.accountCooldowns?.antigravity,
      'all',
      hostTarget,
      at,
      STALE_THRESHOLD_MS
    )
    const candidateId = res && 'candidate' in res ? res.candidate.accountId : undefined
    const chosen = candidateId
      ? snapshot.backups.find((b) => b.account.id === candidateId)
      : undefined
    if (!candidateId || !chosen || !isHigher(snapshot.orderedIds, candidateId, currentIndex)) {
      return
    }
    const homePath = resolveAntigravityHostHome(await agy.launchEnv(latest), process.platform)
    let releaseWrite: (() => void) | undefined
    await applyAntigravityAccountSelection(
      agy.runtime,
      service,
      { target: hostTarget, accountId: candidateId, movesRunningSessions: true },
      {
        source: snapshot.selectedAccountId,
        prepare: async () => {
          if (!canRecover() || !isAgyCredentialSignedIn(chosen.parsed, now())) {
            return undefined
          }
          const personal = await agySignsInWithPersonalGoogle(homePath)
          return () => {
            if (
              !personal ||
              !canRecover() ||
              !(releaseWrite = reserveAntigravityAutomaticLoginWrite())
            ) {
              throw new AntigravitySelectionSuperseded()
            }
          }
        }
      }
    )
      .catch((error: unknown) => {
        if (!(error instanceof AntigravitySelectionSuperseded)) {
          throw error
        }
      })
      .finally(() => releaseWrite?.())
  })
}

export async function recoverOpenCodeHostAccount(
  deps: AutomaticAccountRecoveryDeps,
  now: () => number
): Promise<void> {
  const settings = deps.settings()
  const service = deps.managedDataService()
  const state = service.list('opencode')
  const currentIndex = state.activeAccountId
    ? state.accounts.findIndex((a) => a.id === state.activeAccountId)
    : -1
  const usable = (s: typeof settings, id: string, at: number) =>
    !readPausedAccountIds(s, 'opencode').has(id) &&
    !((s.accountCooldowns?.opencode?.[id] ?? 0) > at)
  const target =
    settings.automaticAccountSwitching === true && currentIndex > 0
      ? state.accounts
          .slice(0, currentIndex)
          .find((a) => a.signedOutAt === undefined && usable(settings, a.id, now()))
      : undefined
  if (target) {
    await service.select(
      'opencode',
      target.id,
      (cur) =>
        cur === state.activeAccountId &&
        deps.settings().automaticAccountSwitching === true &&
        usable(deps.settings(), target.id, now())
    )
  }
}
