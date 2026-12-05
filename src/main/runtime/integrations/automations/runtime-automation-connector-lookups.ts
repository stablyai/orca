// What a bot automation's save looks up through this host's Orca Cloud. Each is set with the
// connector, and reads as nothing until then.
import type { ConnectorRefResolver } from '../../../connector-cloud/connector-ref-resolution'
import type { DiscordChannelsLookup } from '../../../automations/bot-automation-discord-place'
import type { Bot } from '../../../../shared/bot-types'
import type { TriggerPeopleSearch } from '../../../automations/bot-trigger-people'
import { NO_CLOUD_TRIGGERS } from '../../../automations/bot-trigger-people'

export class RuntimeAutomationConnectorLookups {
  /** Whether this host's Orca Cloud binds an event run to its thread. */
  takesThreadReplies: () => boolean = () => false
  /** Looks places up as refs where this host's Orca Cloud takes them. */
  placeRefs: () => ConnectorRefResolver | null = () => null
  /** A bot's Discord server's channels, for a results place there. */
  discordChannels: DiscordChannelsLookup = async () => null
  /** Who a rule's from= names, where this host's Orca Cloud takes it. */
  triggerPeople: (bot: Bot) => TriggerPeopleSearch | null = () => null
  /** Which rules this host's Orca Cloud takes (CloudTriggers). */
  cloudTriggers = () => NO_CLOUD_TRIGGERS
}
