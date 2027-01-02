import { fetchMistralVibeUsage, mistralVibeUsageAccountId } from './mistral-vibe-app-server-usage'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import type { RateLimitService } from '../../service/rate-limit-service'

export function installMistralVibeUsageSource(rateLimits: RateLimitService): void {
  rateLimits.setMistralVibeUsageSource({
    ownsDefault: false,
    accountId: mistralVibeUsageAccountId,
    read: fetchMistralVibeUsage
  })
  getManagedDataAccountService().onChanged(() => {
    rateLimits.invalidateMistralVibeUsage()
    void rateLimits.refreshMistralVibe().catch(() => {})
  })
}
