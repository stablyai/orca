import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  isSameRuntimeTarget,
  type AntigravityUsageLogin,
  type AntigravityUsageReadFinish,
  type AntigravityUsageReadStart
} from '../rate-limits/providers/antigravity/antigravity-account-usage'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount,
  StoredAntigravityUsage
} from './native-account-store'
import type { AntigravityNativeCredential } from './native-credential-codec'

type CurrentAntigravityUsageLogin = {
  vault: AntigravityAccountVault
  login: AntigravityUsageLogin | null
}

// agy's token refresh drops the id_token but keeps the grant's refresh token.
export function isSameAntigravityLogin(
  left: AntigravityNativeCredential,
  right: AntigravityNativeCredential
): boolean {
  if (left.authMethod !== right.authMethod) {
    return false
  }
  if (left.identity && right.identity) {
    return left.identity.subject === right.identity.subject
  }
  if (left.refreshToken && right.refreshToken) {
    return left.refreshToken === right.refreshToken
  }
  return left.contents === right.contents
}

export function antigravityUsageLogin(
  account: StoredAntigravityAccount | undefined,
  current: AntigravityNativeCredential
): AntigravityUsageLogin {
  // A saved account keeps its subject across refreshes that drop the id_token.
  const subject = current.identity?.subject ?? account?.subject
  return {
    key: `${current.authMethod}\n${subject ?? current.refreshToken ?? current.contents}`,
    accountId: account?.id ?? null,
    email: current.identity?.email ?? account?.email ?? null
  }
}

export function storedAntigravityReading(
  account: StoredAntigravityAccount,
  target: RateLimitRuntimeTarget
): ProviderRateLimits | null {
  return (
    account.usage?.find((entry) => isSameRuntimeTarget(entry.target, target))?.rateLimits ?? null
  )
}

export function withStoredAntigravityReading(
  account: StoredAntigravityAccount,
  target: RateLimitRuntimeTarget,
  rateLimits: ProviderRateLimits
): StoredAntigravityUsage[] {
  return [
    ...(account.usage ?? []).filter((entry) => !isSameRuntimeTarget(entry.target, target)),
    { target, rateLimits }
  ]
}

export class AntigravityAccountUsageReads {
  constructor(
    private readonly store: AntigravityAccountStore,
    private readonly target: RateLimitRuntimeTarget,
    private readonly readCurrent: () => Promise<CurrentAntigravityUsageLogin>
  ) {}

  async begin(): Promise<AntigravityUsageReadStart | null> {
    if ((await this.store.read()).accounts.length === 0) {
      return null
    }
    const { vault, login } = await this.readCurrent()
    return { login, accounts: this.usage(vault, login) }
  }

  async finish(
    login: AntigravityUsageLogin,
    limits: ProviderRateLimits,
    isCurrent: () => boolean
  ): Promise<AntigravityUsageReadFinish> {
    const { vault, login: now } = await this.readCurrent()
    if (!now || now.key !== login.key || !isCurrent()) {
      return { switched: true }
    }
    const account = vault.accounts.find((entry) => entry.id === now.accountId)
    if (account && now.accountId === login.accountId && limits.status === 'ok') {
      account.usage = withStoredAntigravityReading(account, this.target, limits)
      await this.store.write(vault)
    }
    return {
      switched: false,
      account: { id: now.accountId, email: now.email },
      accounts: this.usage(vault, now)
    }
  }

  private usage(
    vault: AntigravityAccountVault,
    login: AntigravityUsageLogin | null
  ): AntigravityAccountUsage[] {
    return vault.accounts.map((account) => ({
      accountId: account.id,
      email: account.email,
      active: account.id === login?.accountId,
      rateLimits: storedAntigravityReading(account, this.target)
    }))
  }
}
