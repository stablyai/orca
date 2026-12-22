import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { MANAGED_ACCOUNT_LANES } from './automatic-switch-adapter'
import {
  boundedSwitchAwait,
  SWITCH_BOUNDED_TIMEOUT,
  SWITCH_LOCAL_OP_TIMEOUT_MS
} from './automatic-switch-onward'
import { sameAutomaticSwitchSettings, type AccountSwitchSettings } from './automatic-switch-reason'
import {
  accountShowsRecovery,
  higherAccounts,
  type RecoveryProvider
} from './automatic-account-recovery-rules'
import {
  clearSystemCooldownMarks,
  reconcileSystemCooldownMarks
} from './automatic-account-recovery-cleanup'
import {
  requestBackgroundRefresh,
  resolveRecoverableHigherTarget
} from './automatic-account-recovery-candidates'
import type {
  AutomaticAccountRecoveryDeps,
  AutomaticAccountRecoveryRunOptions
} from './automatic-account-recovery-types'
import { guardRecoveryObservations } from './automatic-account-recovery-readings'
import { hostSelectionId } from './host-account-mutation-queue'
import { latestAccountReading } from './next-account-resolution'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'

const launchHomePath = (home: AgentSessionAccountHome | null): string | null =>
  home && isLegacyAgentSessionAccountHome(home) ? home.path : null

type SelectTargetOptions = {
  targetId: string | null
  readingAccountId: string | null
  covered: boolean
  before: AccountSwitchSettings
  currentId: string | null
  isCancelled?: () => boolean
  onCommitted?: () => void
}

async function selectTarget(
  deps: AutomaticAccountRecoveryDeps,
  provider: RecoveryProvider,
  options: SelectTargetOptions
): Promise<boolean> {
  const { targetId, readingAccountId, covered, before, currentId, isCancelled, onCommitted } =
    options
  if (isCancelled?.()) {
    return false
  }
  const selection = deps.hostAccountSelection(provider)
  if (!selection || !selection.accountMutationIdle()) {
    return false
  }
  const superseded = new Error('Automatic account recovery superseded')
  const deadline = (deps.now ?? Date.now)() + SWITCH_LOCAL_OP_TIMEOUT_MS
  let confirmed = false
  const confirm = () => {
    if (confirmed || isCancelled?.()) {
      return
    }
    confirmed = true
    onCommitted?.()
  }
  const selectPromise = selection.selectHostAccountIfIdle(
    targetId,
    (stillIdle, selectedCovered) => {
      const latest = deps.settings()
      const observations = guardRecoveryObservations(
        provider,
        deps.rateLimits()?.cachedAccountUsage(provider, true),
        deps.readingGuard
      )
      const reading = latestAccountReading(observations, readingAccountId)
      if (
        !stillIdle() ||
        isCancelled?.() ||
        (provider === 'claude' && targetId !== null && selectedCovered !== covered) ||
        latest.automaticAccountSwitching !== true ||
        !sameAutomaticSwitchSettings(provider, before, latest, MANAGED_ACCOUNT_LANES[provider]) ||
        hostSelectionId(provider, latest) !== currentId ||
        !reading ||
        !accountShowsRecovery(
          provider,
          targetId,
          latest,
          reading,
          (deps.now ?? Date.now)(),
          covered
        )
      ) {
        throw superseded
      }
    },
    { preserveExistingChats: true }
  )
  if (!selectPromise) {
    return false
  }
  const currentSelectionSettled = () =>
    provider !== 'claude' && hostSelectionId(provider, deps.settings()) === targetId
  try {
    const moved = await boundedSwitchAwait(selectPromise, deadline, deps.now ?? Date.now)
    if (isCancelled?.()) {
      return false
    }
    if (moved !== undefined && moved.activeAccountId === targetId) {
      confirm()
      return true
    }
    return false
  } catch (error) {
    if (error === superseded) {
      return false
    }
    void selectPromise
      .then(
        (moved) => {
          if (moved !== undefined && moved.activeAccountId === targetId) {
            confirm()
          } else if (currentSelectionSettled()) {
            confirm()
          }
        },
        () => {
          if (currentSelectionSettled()) {
            confirm()
          }
        }
      )
      .catch(() => {})
    if (error === SWITCH_BOUNDED_TIMEOUT) {
      return false
    }
    if (currentSelectionSettled()) {
      confirm()
    }
    throw error
  }
}

export async function recoverPreferredHostAccount(
  deps: AutomaticAccountRecoveryDeps,
  provider: RecoveryProvider,
  options: AutomaticAccountRecoveryRunOptions = {}
): Promise<void> {
  const isCancelled = options.isCancelled
  if (isCancelled?.()) {
    return
  }
  const settings = deps.settings()
  const now = (deps.now ?? Date.now)()
  const state = higherAccounts(provider, settings, now)
  if (!state) {
    if (!isCancelled?.()) {
      reconcileSystemCooldownMarks(deps, provider)
    }
    return
  }
  const selection = deps.hostAccountSelection(provider)
  const rateLimits = deps.rateLimits()
  if (!selection || !selection.accountMutationIdle() || !rateLimits) {
    return
  }
  const launchEnv = deps.launchEnv(provider, settings)
  if (
    provider === 'claude' &&
    CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => launchEnv[name]?.trim())
  ) {
    return
  }
  const home = launchHomePath(await deps.hostLaunchHome(provider))
  if (isCancelled?.() || !home) {
    return
  }
  const observations = guardRecoveryObservations(
    provider,
    rateLimits.cachedAccountUsage(provider, true),
    deps.readingGuard
  )
  if (state.systemDefault) {
    const reading = latestAccountReading(observations, null)
    if (
      !reading ||
      reading.status !== 'ok' ||
      reading.error !== null ||
      now - reading.updatedAt > STALE_THRESHOLD_MS
    ) {
      requestBackgroundRefresh(deps, provider, options)
    } else if (accountShowsRecovery(provider, null, settings, reading, now)) {
      const cutoff = now
      const moved = await selectTarget(deps, provider, {
        targetId: null,
        readingAccountId: null,
        covered: false,
        before: settings,
        currentId: state.currentId,
        onCommitted: () => {
          if (!isCancelled?.()) {
            clearSystemCooldownMarks(deps, provider, cutoff)
          }
        },
        isCancelled
      })
      if (isCancelled?.()) {
        return
      }
      if (moved) {
        return
      }
    }
  }
  if (!state.higher.length) {
    return
  }
  const target = await resolveRecoverableHigherTarget({
    deps,
    provider,
    state,
    settings,
    launchEnv,
    home,
    observations,
    now,
    run: options
  })
  if (isCancelled?.() || !target) {
    return
  }
  await selectTarget(deps, provider, {
    targetId: target.targetId,
    readingAccountId: target.readingAccountId,
    covered: target.covered,
    before: settings,
    currentId: state.currentId,
    isCancelled
  })
}
