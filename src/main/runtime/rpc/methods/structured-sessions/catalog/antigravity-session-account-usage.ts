import { homedir } from 'node:os'
import {
  AntigravityChatAuthConfigError,
  resolveAntigravityChatAuthConfig
} from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AgentSessionUsageAccount } from '#shared/agent-session/lifecycle/accounts/agent-session-account-usage'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { AGY_HOST_SELECTION } from '../../../../../antigravity/accounts/agy-account-selection'
import { agySignsInWithPersonalGoogle } from '../../../../../antigravity/acp/antigravity-host-acp'
import { hostShellEnvironment } from '../../../../agent-session/environment/structured-agent-shell-environment'
import { probeAntigravityUsageVault } from '../../../../../antigravity/accounts/native-account-vault-probe'
import { antigravityCommandName } from '../../../../../rate-limits/providers/antigravity/antigravity-usage-command'
import {
  buildAntigravityHostProbeEnv,
  resolveAntigravityHostProgram
} from '../../../../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import {
  getAntigravityAccountService,
  getAntigravityAccountVaultPath
} from '../../../../../antigravity/accounts/native-account-host'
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

async function canReadAccounts(signal: AbortSignal): Promise<boolean> {
  const vault = await probeAntigravityUsageVault(getAntigravityAccountVaultPath())
  if (signal.aborted || vault.status === 'error') {
    return false
  }
  // Removals keep an empty vault file, which must not read agy's login before agy is found.
  if (vault.status === 'present') {
    const service = await getAntigravityAccountService({ runtime: 'host' })
    const { accountIds } = await service.readSelection()
    if (signal.aborted || accountIds.length > 0) {
      return !signal.aborted
    }
  }
  const platform = process.platform
  const env = buildAntigravityHostProbeEnv(await hostShellEnvironment(), platform)
  if (signal.aborted) {
    return false
  }
  return Boolean(await resolveAntigravityHostProgram(antigravityCommandName(), { platform, env }))
}

export const readAntigravityAccountUsage: SessionAccountUsageReader = async ({
  runtime,
  signal
}) => {
  if (signal.aborted) {
    return { status: 'failed' }
  }
  let method
  try {
    method = resolveAntigravityChatAuthConfig(
      runtime.parts.host.requireStore().getSettings().antigravityChatAuth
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
  const eligible = await canReadAccounts(signal).catch(() => false)
  if (signal.aborted) {
    return { status: 'failed' }
  }
  if (!eligible) {
    return unavailable(
      method === 'oauth-business'
        ? { kind: 'billing', method }
        : { kind: 'unknown', reason: 'unreadable' }
    )
  }
  const guest = await isWslHostOrcadProcessAsync()
  if (signal.aborted) {
    return { status: 'failed' }
  }
  const vault = await getAntigravityAccountService({ runtime: 'host' })
    .then((service) => (signal.aborted ? null : service.listAccounts()))
    .catch(() => null)
  if (signal.aborted) {
    return { status: 'failed' }
  }
  const current = vault?.currentAccount
  if (!vault || guest) {
    if (method === 'oauth-business') {
      return unavailable({ kind: 'billing', method, email: current?.email ?? undefined })
    }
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
  const personal = saved || (await agySignsInWithPersonalGoogle(homedir()))
  if (signal.aborted) {
    return { status: 'failed' }
  }
  if (!personal) {
    return unavailable({ kind: 'billing', method: 'apiKey' })
  }
  if (!saved && !current) {
    return unavailable({ kind: 'unknown', reason: 'signedOut' })
  }
  if (!saved && current?.unread) {
    return unavailable({ kind: 'unknown', reason: 'keychainLocked' })
  }
  const state = await runtime.parts.host.accounts
    .usageRateLimits()
    ?.getState()
    .catch(() => undefined)
  if (signal.aborted) {
    return { status: 'failed' }
  }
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
    const email = current?.email?.trim()
    account = email ? { kind: 'shared', email } : { kind: 'unknown', reason: 'unreadable' }
    reading =
      email && identity?.id === null && identity.email?.trim().toLowerCase() === email.toLowerCase()
        ? active
        : null
  }
  return reading ? { status: 'ok', account, rateLimits: reading } : unavailable(account)
}
