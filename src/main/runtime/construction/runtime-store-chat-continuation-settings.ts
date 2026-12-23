import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

/** Opt-ins that let the host continue a chat without a person's message. */
export type RuntimeStoreChatContinuationSettings = Partial<
  Pick<
    GlobalSettings,
    'nativeChatAutoContinueAfterUsageLimit' | 'nativeChatAutoContinueOnTransientError'
  >
>
