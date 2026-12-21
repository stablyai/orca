import type { XiaomiMimoRateLimitConfig } from './service-types'

export class XiaomiMimoCycleState {
  fetchGeneration = 0
  lastConfigHash = ''
  configResolver: (() => XiaomiMimoRateLimitConfig | Promise<XiaomiMimoRateLimitConfig>) | null =
    null
}
