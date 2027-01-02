import type { GlobalSettings } from '#shared/settings/global-settings-types'

type OfferSettings = Pick<GlobalSettings, 'agentDefaultSurface' | 'nativeChatPromptHistory'>

/** A chat keeps what was sent to it; a terminal agent that fails to start can lose its prompt. */
export const needsPromptHistory = (
  settings: Pick<OfferSettings, 'agentDefaultSurface'> | null
): boolean => settings !== null && settings.agentDefaultSurface !== 'chat'

export const offersPromptHistory = (settings: OfferSettings | null): boolean =>
  needsPromptHistory(settings) && settings?.nativeChatPromptHistory !== false
