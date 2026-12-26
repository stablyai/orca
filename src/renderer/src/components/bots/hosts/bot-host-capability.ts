// Whether a bot's host takes a newer field or value, from its last verified status.
// This app's own host always takes it.
import type { BotRef } from '@/lib/bot-hosts'
import { botHostHasCapability } from '@/lib/bot-host-capability'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'

export function botHostTakes(bot: BotRef, capability: RuntimeCapability): boolean {
  return botHostHasCapability(bot.hostId, capability, readRuntimeStatuses())
}
