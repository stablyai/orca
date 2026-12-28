import { useBotSlackIcons } from './use-bot-slack-icons'

/** Mounted only while bots are on, so mascot drawing stays out of the boot graph until then. */
export function BotSlackIconsPublisher(): null {
  useBotSlackIcons()
  return null
}
