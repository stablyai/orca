import type { BotWorkChoices } from '#shared/bots/settings/bot-work-choices'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

const WORK_CHOICES_PREFIX = 'bot-work-choices:'

/** The two rows on how a computer's bots work, or one of them, on the Bots page itself. */
export function botWorkChoicesRowId(hostId: ExecutionHostId, key?: keyof BotWorkChoices): string {
  return `${WORK_CHOICES_PREFIX}${hostId}${key ? `:${key}` : ''}`
}

export const isBotWorkChoicesRowId = (sectionId: string | undefined): boolean =>
  sectionId?.startsWith(WORK_CHOICES_PREFIX) === true
