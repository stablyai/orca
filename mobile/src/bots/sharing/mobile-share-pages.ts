// What Share bot's pages read and change on the phone, and when an automation runs.
import type { BotShareFlagSpot } from '#shared/bots/sharing/bot-share-flag-spots'
import type { BotSharePage } from '#shared/bots/sharing/bot-share-pages'
import { automationEventKind } from '#shared/automation-event-triggers'
import { formatAutomationSchedule } from '../../automations/automation-schedule-label'
import type { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { eventLabel } from '../core/mobile-bot-sheet-copy'
import type { PhoneShareCandidate, PhoneShareSelection } from './bot-share-operations'

// Old names for two files that #81316 changes.
export {
  botShareFlagPage as shareFlagPage,
  type BotShareList as ShareList,
  type BotSharePartPage as SharePartPage
} from '#shared/bots/sharing/bot-share-pages'

export type ShareContext = {
  client: RpcClient | null
  botId: string
  candidate: PhoneShareCandidate
  selection: PhoneShareSelection
  select: (change: Partial<PhoneShareSelection>) => void
  spots: BotShareFlagSpot[]
  open: (page: BotSharePage) => void
  note: string
  setNote: (note: string) => void
}

export function scheduleWhen(
  rrule: string,
  t: ReturnType<typeof useMobileTranslation>,
  locale: string
): string {
  return formatAutomationSchedule(rrule, t, locale)
}

export function eventWhen(
  source: string,
  event: string,
  t: ReturnType<typeof useMobileTranslation>
): string {
  return automationEventKind(source, event) ? eventLabel({ source, event }, t) : event
}

/** One automation can start on several events; it is ticked and shown once. */
export function uniqueEvents<Event extends { automationId: string }>(events: readonly Event[]) {
  return events.filter(
    (entry, index) => events.findIndex((e) => e.automationId === entry.automationId) === index
  )
}

/** Why an item stays out of the link, as its row says. */
export function notShared(why: string, t: ReturnType<typeof useMobileTranslation>): string {
  switch (why) {
    case 'webhook':
      return t('bots.share.webhookNotShared', 'Webhook · not shared')
    case 'command':
      return t('bots.share.commandNotShared', 'Command · not shared')
    case 'link':
      return t('bots.share.fileLinkNotShared', 'Has a symlink or hard link · not shared')
    case 'size':
      return t('bots.share.tooLargeNotShared', 'Too large · not shared')
    case 'unreadable':
      return t('bots.share.unreadableNotShared', 'Can’t be read · not shared')
    case 'limit':
      return t('bots.share.overLimitNotShared', 'Over the skill limit · not shared')
    default:
      return t('bots.share.notShared', 'Not shared')
  }
}
