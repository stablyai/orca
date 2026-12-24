import * as z from 'zod'
import { parseBotAvatar } from '../../../src/shared/bot-avatar'
import { botFallback } from '../../../src/shared/bots/bot-avatar-fallback'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { PhoneBot } from '../bots/core/host-bots-operations'
import type { StoredHostProfile } from '../host-catalog/host-profile'

// The shape OrcaShortcutsStore.swift decodes; a field Swift reads as optional is omitted, never null.
export const shortcutBotSchema = z.object({
  id: z.string().min(1),
  pairedHostId: z.string().min(1),
  executionHostId: z.string().min(1),
  // The computer's `pairingId`, so a message made from this list names its pairing.
  pairingId: z.string().min(1).optional(),
  botId: z.string().min(1),
  name: z.string(),
  computerName: z.string(),
  folderWorkspaceId: z.string().min(1),
  mascot: z.string().optional(),
  color: z.string().optional(),
  initial: z.string()
})

export type ShortcutBot = z.output<typeof shortcutBotSchema>

export const shortcutBotSnapshotSchema = z.object({
  savedAt: z.number(),
  bots: z.array(shortcutBotSchema)
})

/** Where a listing key's bots run: `hostBotsKey` joins the paired host and execution host. */
export function shortcutBotsPlace(key: string): { pairedHostId: string; executionHostId: string } {
  const newline = key.indexOf('\n')
  return newline === -1
    ? { pairedHostId: key, executionHostId: LOCAL_EXECUTION_HOST_ID }
    : { pairedHostId: key.slice(0, newline), executionHostId: key.slice(newline + 1) }
}

export function shortcutBot(
  place: { pairedHostId: string; executionHostId: string },
  computer: Pick<StoredHostProfile, 'name' | 'pairingId'>,
  bot: PhoneBot
): ShortcutBot {
  const avatar = parseBotAvatar(bot.avatar)
  return {
    // Two computers can each have a bot with one id.
    id: JSON.stringify([place.pairedHostId, place.executionHostId, bot.id]),
    ...place,
    ...(computer.pairingId ? { pairingId: computer.pairingId } : {}),
    botId: bot.id,
    name: bot.name,
    computerName: computer.name,
    folderWorkspaceId: bot.folderWorkspaceId,
    ...(avatar?.kind === 'mascot' ? { mascot: avatar.id } : {}),
    ...(bot.avatarColor ? { color: bot.avatarColor } : {}),
    initial: botFallback(bot)
  }
}
