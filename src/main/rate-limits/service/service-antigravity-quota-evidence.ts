import { RateLimitServiceFetchPolicy } from './service-fetch-policy'
import {
  antigravityQuotaSource,
  type AntigravityQuotaCut,
  type AntigravityQuotaEvidence
} from '../../antigravity/antigravity-quota-evidence'
import { hostShellEnvironment } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { resolveAntigravityHostHome } from '../providers/antigravity/antigravity-usage-host-program'
import {
  checkHostAntigravityUsageCredentials,
  ownsAntigravityQuotaCredential
} from '../providers/antigravity/antigravity-usage-credential-gate'

export abstract class RateLimitServiceAntigravityQuotaEvidence extends RateLimitServiceFetchPolicy {
  antigravityAutomaticReading() {
    const reading = this.state.antigravity
    return this.canReadAntigravityQuotaEvidence() &&
      reading?.usageMetadata?.antigravityQuota?.remainingFraction === 0
      ? reading
      : null
  }

  protected accountSwitchingEnabled = () => false

  setAccountSwitchingEnabled(read: () => boolean): void {
    this.accountSwitchingEnabled = read
  }

  canReadAntigravityQuotaEvidence(): boolean {
    return (
      this.accountSwitchingEnabled() &&
      this.antigravityFetchTarget.runtime === 'host' &&
      this.antigravityFetchTarget.wslDistro === null &&
      this.isProviderUsageEnabled('antigravity')
    )
  }

  async readAntigravityQuotaEvidence(
    input: AntigravityQuotaCut
  ): Promise<AntigravityQuotaEvidence | null> {
    const reader = this.antigravityAccountUsageRecorder?.readQuotaEvidence
    const reading = this.state.antigravity
    if (!reader || !reading || !this.canReadAntigravityQuotaEvidence()) {
      return null
    }
    const accountId = antigravityQuotaSource(input, reading, Date.now())
    const platform = process.platform
    const launchEnv = 'environment' in input.launch ? input.launch.environment : undefined
    if (
      !accountId ||
      (launchEnv &&
        !ownsAntigravityQuotaCredential(
          launchEnv,
          resolveAntigravityHostHome(launchEnv, platform),
          platform
        ))
    ) {
      return null
    }
    const generation = this.antigravityFetchGeneration
    const signal = this.providerUsageAbortSignal('antigravity')
    const stillCurrent = () =>
      !signal.aborted &&
      this.state.antigravity === reading &&
      generation === this.antigravityFetchGeneration &&
      this.canReadAntigravityQuotaEvidence()
    try {
      const env = await hostShellEnvironment(true)
      const homePath = resolveAntigravityHostHome(env, platform)
      if (
        !stillCurrent() ||
        !ownsAntigravityQuotaCredential(env, homePath, platform) ||
        (await checkHostAntigravityUsageCredentials({
          homePath,
          env,
          platform,
          signal,
          now: Date.now
        })) ||
        !stillCurrent()
      ) {
        return null
      }
      const evidence = await reader(accountId, reading)
      return stillCurrent() && evidence && evidence.validUntil > Date.now() ? evidence : null
    } catch {
      return null
    }
  }
}
