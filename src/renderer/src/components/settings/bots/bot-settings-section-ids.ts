import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

export const BOTS_SETTINGS_SECTION_ID = 'bots'

const BOT_SECTION_PREFIX = 'bot-'

/** Keep existing local links. Remote ids include their computer, escaped for use in the DOM. */
export function botSettingsTargetId(bot: BotRef): string {
  return bot.hostId === LOCAL_EXECUTION_HOST_ID ? bot.id : encodeURIComponent(botRefKey(bot))
}

export function botSettingsSectionId(botId: string): string {
  return `${BOT_SECTION_PREFIX}${botId}`
}

export function botIdFromSettingsSectionId(sectionId: string): string | null {
  return sectionId.startsWith(BOT_SECTION_PREFIX)
    ? sectionId.slice(BOT_SECTION_PREFIX.length)
    : null
}

/** Bots and each bot's page act on every computer at once, so they take no computer picker. */
export function isBotsSettingsSection(sectionId: string): boolean {
  return sectionId === BOTS_SETTINGS_SECTION_ID || botIdFromSettingsSectionId(sectionId) !== null
}

/** Where a bot's section id opens Settings: its page under Bots; null for any other section. */
export function botSettingsTargetFromSectionId(
  sectionId: string
): { pane: 'bots'; repoId: null; sectionId: string } | null {
  const botId = botIdFromSettingsSectionId(sectionId)
  return botId === null ? null : { pane: 'bots', repoId: null, sectionId: botId }
}
