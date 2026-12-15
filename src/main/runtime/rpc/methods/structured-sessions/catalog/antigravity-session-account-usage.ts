import { homedir } from 'node:os'
import {
  AntigravityChatAuthConfigError,
  resolveAntigravityChatAuthConfig
} from '../../../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AgentSessionUsageAccount } from '../../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-usage'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AGY_HOST_SELECTION } from '../../../../../antigravity/agy-account-selection'
import { agySignsInWithPersonalGoogle } from '../../../../../antigravity/antigravity-host-acp'
import { getAntigravityAccountService } from '../../../../../antigravity/native-account-host'
import { isWslHostOrcadProcessAsync } from '../../../../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { SessionAccountUsageReader } from './structured-agent-session-account-usage'

function unavailable(account: AgentSessionUsageAccount, error: string | null = null) {
  const rateLimits: ProviderRateLimits = {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    status: 'unavailable',
    error
  }
  if (
    account.kind === 'billing' &&
    (account.method === 'gemini-api-key' || account.method === 'agent-platform')
  ) {
    rateLimits.usageMetadata = { chatBilledMethod: account.method }
  }
  return { status: 'ok' as const, account, rateLimits }
}

function usable(reading: ProviderRateLimits | null | undefined) {
  return reading &&
    !reading.usageMetadata?.chatBilledMethod &&
    (reading.status === 'ok' ||
      ((reading.status === 'error' || reading.status === 'unavailable') && reading.error))
    ? reading
    : null
}

export const readAntigravityAccountUsage: SessionAccountUsageReader = async ({ runtime }) => {
  let method
  try {
    method = resolveAntigravityChatAuthConfig(
      runtime.requireStore().getSettings().antigravityChatAuth
    ).method
  } catch (error) {
    if (error instanceof AntigravityChatAuthConfigError) {
      return unavailable({ kind: 'unknown', reason: 'unreadable' }, error.message)
    }
    throw error
  }
  if (method === 'gemini-api-key' || method === 'agent-platform') {
    return unavailable({ kind: 'billing', method })
  }
  const guest = await isWslHostOrcadProcessAsync()
  const vault = await getAntigravityAccountService({ runtime: 'host' })
    .then((service) => service.listAccounts())
    .catch(() => null)
  const current = vault?.currentAccount
  if (!vault || guest) {
    return unavailable(
      current?.email
        ? { kind: 'shared', email: current.email }
        : { kind: 'unknown', reason: 'unreadable' }
    )
  }
  const selected = AGY_HOST_SELECTION.target() === null ? null : vault.selectedAccountId
  const saved = vault.accounts.find((a) => a.id === selected)
  if (selected && !saved) {
    return unavailable({ kind: 'unknown', reason: 'unreadable' })
  }
  if (method === 'oauth-business') {
    return unavailable({
      kind: 'billing',
      method,
      email: (saved ? saved.email : current?.email) ?? undefined,
      displayName: saved?.displayName
    })
  }
  if (!saved && !(await agySignsInWithPersonalGoogle(homedir()))) {
    return unavailable({ kind: 'billing', method: 'apiKey' })
  }
  if (!saved && !current) {
    return unavailable({ kind: 'unknown', reason: 'signedOut' })
  }
  if (!saved && current?.unread) {
    return unavailable({ kind: 'unknown', reason: 'keychainLocked' })
  }
  const state = await runtime
    .getUsageRateLimits()
    ?.getState()
    .catch(() => undefined)
  const hostState = state?.antigravityTarget?.runtime === 'wsl' ? undefined : state
  const active = usable(hostState?.antigravity)
  const identity = active?.usageMetadata?.account
  let account: AgentSessionUsageAccount
  let reading
  if (saved) {
    account = { kind: 'managed', email: saved.email ?? '', displayName: saved.displayName }
    const cached = hostState?.antigravityAccounts?.find((a) => a.accountId === saved.id)?.rateLimits
    reading = identity?.id === saved.id ? active : usable(cached)
  } else {
    const direct = identity?.id === null ? identity : null
    const email = current?.email || direct?.email
    account = email ? { kind: 'shared', email } : { kind: 'unknown', reason: 'unreadable' }
    reading = direct && (!direct.email || direct.email === email) ? active : null
  }
  return reading ? { status: 'ok', account, rateLimits: reading } : unavailable(account)
}
