import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  ANTIGRAVITY_USAGE_HOST_TARGET,
  type AntigravityUsageLogin,
  type AntigravityUsageReadFinish,
  type AntigravityUsageReadStart
} from '../rate-limits/providers/antigravity/antigravity-account-usage'
import { fetchGoogleIdentity } from './google-userinfo-identity'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend,
  type AntigravityLaunchRestore
} from './native-account-service'
import type { AntigravityAccountStore } from './native-account-store'
import { AntigravityAccountUsageReads, antigravityUsageLogin } from './native-account-usage-reading'

export class AntigravityAccountServiceWithUsage extends AntigravityAccountService {
  private readonly usageReads: AntigravityAccountUsageReads

  constructor(
    store: AntigravityAccountStore,
    backend: AntigravityCredentialBackend,
    now: () => number = Date.now,
    lookupIdentity = fetchGoogleIdentity,
    launchRestore?: AntigravityLaunchRestore,
    target: RateLimitRuntimeTarget = ANTIGRAVITY_USAGE_HOST_TARGET
  ) {
    super(store, backend, now, lookupIdentity, launchRestore)
    this.usageReads = new AntigravityAccountUsageReads(store, target, () =>
      this.readCurrentUsageLogin()
    )
  }

  beginUsageRead(): Promise<AntigravityUsageReadStart | null> {
    return this.serialize(() => this.usageReads.begin(), false)
  }

  finishUsageRead(
    login: AntigravityUsageLogin,
    limits: ProviderRateLimits,
    isCurrent: () => boolean
  ): Promise<AntigravityUsageReadFinish> {
    return this.serialize(() => this.usageReads.finish(login, limits, isCurrent), false)
  }

  private async readCurrentUsageLogin() {
    const quiet = await this.backend.readWithoutPrompt?.()
    if (quiet && 'fingerprint' in quiet) {
      const vault = await this.store.read()
      const login = await this.logins.known(vault, quiet.fingerprint)
      return {
        vault,
        login: login
          ? {
              key: `keychain\n${quiet.fingerprint}`,
              accountId: login.accountId,
              email: login.email
            }
          : null
      }
    }
    const { vault, current } = await this.reconcile(undefined, quiet)
    return {
      vault,
      login: current
        ? antigravityUsageLogin(
            vault.accounts.find((account) => this.matches(account, current)),
            current
          )
        : null
    }
  }
}
