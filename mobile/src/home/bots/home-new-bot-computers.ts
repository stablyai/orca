import { pairedNewBotComputers, type NewBotComputer } from '../../bots/create/new-bot-computers'
import type { BotComputerAnswer } from '../../bots/links/bot-link-host-reads'
import type { Translate } from '../../i18n/mobile-i18n'
import type { HomeComputerEntry } from './home-computer-record'

/** A stale answer can still show rows, but never authorizes creation. */
export function homeNewBotComputers(
  bots: { computers: readonly HomeComputerEntry[]; labels: ReadonlyMap<string, string> },
  t: Translate
): NewBotComputer[] {
  const notConnectedIds = new Set(
    bots.computers.filter((computer) => computer.notConnected).map((computer) => computer.key)
  )
  const asAnswered = bots.computers.map((computer): BotComputerAnswer & { readFailed?: true } =>
    computer.mode === 'live'
      ? computer
      : {
          ...computer,
          answer: { kind: computer.mode === 'offline' ? 'unreachable' : 'unreadable' }
        }
  )
  return pairedNewBotComputers(
    asAnswered,
    (computer) => bots.labels.get(computer.key) ?? '',
    t
  ).map((entry) =>
    notConnectedIds.has(entry.id)
      ? { ...entry, refusal: t('hostScreen.hostScreenHeader.notConnected', 'Not connected') }
      : entry
  )
}
