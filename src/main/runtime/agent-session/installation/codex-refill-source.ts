import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { readPausedAccountIds } from '../../../../shared/settings/paused-accounts'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import { codexRefillLogin } from '../../../codex/structured/launch/codex-refill-login'
import { mayReadAllowance } from '../../../rate-limits/providers/codex/codex-allowance'
import type { UsageLimitAccountSourceDeps } from './usage-limit-account-usage'

function selectedOwner(
  settings: ReturnType<UsageLimitAccountSourceDeps['settings']>,
  home: string
) {
  const owners = settings.codexManagedAccounts?.filter(
    (a) =>
      (a.managedHomeRuntime ?? 'host') === 'host' &&
      normalizeRuntimePathForComparison(a.managedHomePath) === home
  )
  const owner = owners?.length === 1 ? owners[0] : undefined
  if (
    !owner ||
    owner.id !== hostSelectionId('codex', settings) ||
    !((owner.signedOutAt ?? -Infinity) < owner.lastAuthenticatedAt) ||
    readPausedAccountIds(settings, 'codex').has(owner.id)
  ) {
    return
  }
  return owner
}

export function codexUsageScope(...args: Parameters<typeof codexRefillSource>) {
  const settings = args[1]
  return {
    unmanagedCodex: hostSelectionId('codex', settings) === null,
    codexRefill: codexRefillSource(...args)
  }
}

export function codexRefillSource(
  deps: UsageLimitAccountSourceDeps,
  settings: ReturnType<UsageLimitAccountSourceDeps['settings']>,
  service: NonNullable<ReturnType<UsageLimitAccountSourceDeps['rateLimits']>>,
  path: string
) {
  const home = normalizeRuntimePathForComparison(path)
  const owner = selectedOwner(settings, home)
  if (!owner) {
    return
  }
  const login = codexRefillLogin(owner)
  if (!login) {
    return
  }
  return {
    ...login,
    home: path,
    accountId: owner.id,
    lastAuthenticatedAt: owner.lastAuthenticatedAt,
    enabled: () => {
      const current = deps.settings()
      if (current.nativeChatAutoContinueAfterUsageLimit !== true || service !== deps.rateLimits()) {
        return false
      }
      const selected = selectedOwner(current, home)
      const active = selected && codexRefillLogin(selected)
      return active?.binding === login.binding && active.login === login.login
    },
    refresh: (now: number) =>
      mayReadAllowance(login, now) && service.requestUsageReading('codex', { notWithinMs: 300_000 })
  }
}
