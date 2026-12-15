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

const isHigher = (ids: readonly string[], id: string | undefined, curIdx: number) =>
  Boolean(id && ids.includes(id) && ids.indexOf(id) < curIdx)

const ignoreMatch = <T>(p: Promise<T>, match: (e: unknown) => boolean): Promise<T | undefined> =>
  p.catch((e: unknown) => {
    if (match(e)) {
      return undefined
    }
    throw e
  })

export async function recoverManagedHostAccount(
  provider: OrderedAccountProvider,
  deps: AutomaticAccountRecoveryDeps,
  now: () => number,
  current: () => boolean,
  allowHandoff = true
): Promise<void> {
  const selection = deps.hostAccountSelection(provider)
  if (!selection || !current()) {
    return
  }
  const handoff = async () => {
    if (!allowHandoff) {
      return
    }
    await selection.whenAccountMutationIdle()
    await recoverManagedHostAccount(provider, deps, now, current, false)
  }
  if (!selection.accountMutationIdle()) {
    return handoff()
  }
  const settings = deps.settings()
  const lane = MANAGED_ACCOUNT_LANES[provider]
  const currentId = hostSelectionId(provider, settings)
  const roster = lane.accounts(settings) ?? []
  const orderedIds = normalizeProviderAccountOrder(
    roster,
    settings.providerAccountOrder?.[provider]
  ).map((a) => a.id)
  const curIdx = currentId ? orderedIds.indexOf(currentId) : -1
  const launchEnv = deps.launchEnv(provider, settings)
  const launch =
    curIdx > 0 &&
    !(provider === 'claude' && CLAUDE_NON_SUBSCRIPTION_ENV.some((n) => launchEnv[n]?.trim()))
      ? await deps.hostLaunchHome(provider)
      : null
  if (!launch || !isLegacyAgentSessionAccountHome(launch)) {
    return
  }
  const deadline = now() + SWITCH_LOCAL_OP_TIMEOUT_MS
  const active = roster.find((a) => a.id === currentId)
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const covered =
    active && router && !('managedHomePath' in active)
      ? (await boundedSwitchAwait(claudeRecoveryLogin(router, launchEnv)(active), deadline, now))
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
      onlyAboveCurrent: true,
      skipHistoryCheck: true,
      now: now()
    }),
    deadline,
    now
  )
  const candidateId = 'candidate' in res ? res.candidate.id : undefined
  if (!candidateId || !isHigher(orderedIds, candidateId, curIdx)) {
    return
  }
  const superseded = new Error('Host account recovery superseded')
  if (!current()) {
    return
  }
  if (!selection.accountMutationIdle()) {
    return handoff()
  }
  let interrupted = false
  const selectP = selection.selectHostAccountIfIdle(candidateId, (idle) => {
    const l = deps.settings()
    interrupted = !idle()
    if (
      interrupted ||
      !current() ||
      l.automaticAccountSwitching !== true ||
      !sameAutomaticSwitchSettings(provider, settings, l, lane) ||
      hostSelectionId(provider, l) !== currentId
    ) {
      throw superseded
    }
  })
  const moved = selectP
    ? await ignoreMatch(boundedSwitchAwait(selectP, deadline, now), (e) => e === superseded)
    : undefined
  if (interrupted) {
    return handoff()
  }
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
    const snap = canRecover()
      ? await service.runPromptFreeUsageOp(async ({ store, parseCredential }) => {
          const v = await store.read()
          const b = readAgySwitchBackups(
            v,
            parseCredential,
            readPausedAccountIds(latest, 'antigravity'),
            at
          )
          return (
            b && {
              ...b,
              ids: normalizeProviderAccountOrder(v.accounts, v.accountOrder).map((a) => a.id)
            }
          )
        })
      : undefined
    const curIdx = snap ? snap.ids.indexOf(snap.selectedAccountId) : -1
    const res =
      snap?.backups.length && curIdx > 0
        ? resolveAgySwitchCandidate(
            snap.backups,
            latest.accountCooldowns?.antigravity,
            'all',
            hostTarget,
            at,
            STALE_THRESHOLD_MS
          )
        : undefined
    const id = res && 'candidate' in res ? res.candidate.accountId : undefined
    const chosen = id ? snap?.backups.find((b) => b.account.id === id) : undefined
    if (!snap || !id || !chosen || !isHigher(snap.ids, id, curIdx)) {
      return
    }
    const home = resolveAntigravityHostHome(await agy.launchEnv(latest), process.platform)
    let release: (() => void) | undefined
    await ignoreMatch(
      applyAntigravityAccountSelection(
        agy.runtime,
        service,
        { target: hostTarget, accountId: id, movesRunningSessions: true },
        {
          source: snap.selectedAccountId,
          prepare: async () => {
            if (!canRecover() || !isAgyCredentialSignedIn(chosen.parsed, now())) {
              return undefined
            }
            const personal = await agySignsInWithPersonalGoogle(home)
            return () => {
              if (
                !personal ||
                !canRecover() ||
                !(release = reserveAntigravityAutomaticLoginWrite())
              ) {
                throw new AntigravitySelectionSuperseded()
              }
            }
          }
        }
      ),
      (e) => e instanceof AntigravitySelectionSuperseded
    ).finally(() => release?.())
  })
}

export async function recoverOpenCodeHostAccount(
  deps: AutomaticAccountRecoveryDeps,
  now: () => number
): Promise<void> {
  const s = deps.settings()
  const svc = deps.managedDataService()
  const st = svc.list('opencode')
  const curIdx = st.activeAccountId ? st.accounts.findIndex((a) => a.id === st.activeAccountId) : -1
  const usable = (cfg: typeof s, id: string) =>
    !readPausedAccountIds(cfg, 'opencode').has(id) &&
    !((cfg.accountCooldowns?.opencode?.[id] ?? 0) > now())
  const target =
    s.automaticAccountSwitching === true && curIdx > 0
      ? st.accounts.slice(0, curIdx).find((a) => a.signedOutAt === undefined && usable(s, a.id))
      : undefined
  if (target) {
    await svc.select(
      'opencode',
      target.id,
      (cur) =>
        cur === st.activeAccountId &&
        deps.settings().automaticAccountSwitching === true &&
        usable(deps.settings(), target.id)
    )
  }
}
