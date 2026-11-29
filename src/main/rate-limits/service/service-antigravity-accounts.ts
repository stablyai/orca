import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  AntigravityAccountUsageRecorder,
  AntigravityUsageReadStart
} from '../providers/antigravity/antigravity-account-usage'
import { RateLimitServiceFetchPolicy } from './service-fetch-policy'

type AntigravityAccountRead = AntigravityUsageReadStart & { target: RateLimitRuntimeTarget }

export abstract class RateLimitServiceAntigravityAccounts extends RateLimitServiceFetchPolicy {
  protected async beginAntigravityAccountRead(
    recorder: AntigravityAccountUsageRecorder
  ): Promise<AntigravityAccountRead | null> {
    const target = this.antigravityFetchTarget
    const generation = this.antigravityFetchGeneration
    try {
      const read = await recorder.begin(target)
      if (
        target !== this.antigravityFetchTarget ||
        generation !== this.antigravityFetchGeneration
      ) {
        // Retargeted or invalidated mid-read: these accounts predate the current state.
        return null
      }
      this.antigravityAccounts = read?.accounts ?? []
      return read && { ...read, target }
    } catch {
      // Unverifiable identity leaves the live reading unattributed, as before accounts existed.
      return null
    }
  }

  protected async attributeAntigravityReading(
    read: AntigravityAccountRead | null,
    generation: number,
    limits: ProviderRateLimits
  ): Promise<ProviderRateLimits> {
    const recorder = this.antigravityAccountUsageRecorder
    if (!read?.login || !recorder) {
      return limits
    }
    if (generation !== this.antigravityFetchGeneration) {
      return limits
    }
    let finish
    try {
      finish = await recorder.finish(
        read.target,
        read.login,
        limits,
        () => generation === this.antigravityFetchGeneration
      )
    } catch {
      return limits
    }
    if (generation !== this.antigravityFetchGeneration) {
      return limits
    }
    if (finish.switched) {
      // The reading may belong to either login, so drop it rather than misattribute it.
      this.antigravityFetchGeneration += 1
      this.fullFetchQueued ??= { force: false }
      this.updateState({ ...this.state, antigravity: null })
      return limits
    }
    this.antigravityAccounts = finish.accounts
    return { ...limits, usageMetadata: { ...limits.usageMetadata, account: finish.account } }
  }
}
