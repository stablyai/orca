// A mascot's drawn icon for its look now, as the cloud takes it, kept per bot while its send is out.
import { createHash } from 'node:crypto'
import { botSlackIconLegacyLook } from '../../shared/bots/bot-slack-icon'
import type { BotSlackIcons } from '../bots/bot-slack-icon-store'
import { lookOf } from './bot-avatar-sent'

type DrawnIcon = { version: string; png: string }

export type PreparedIcon = { look: string; icons: number; icon: DrawnIcon | null }

// The drawn icon for the mascot's look now, named by its bytes as an upload is; null sends the mascot
// id. Kept per bot while its send is out; a missing one is kept until its look or icon changes.
export async function drawnMascotIcon(
  bot: Parameters<typeof lookOf>[0] & { id: string },
  icons: number,
  prepared: Map<string, PreparedIcon>,
  read: BotSlackIcons['read']
): Promise<DrawnIcon | null> {
  const look = lookOf(bot)
  if (!look) {
    prepared.delete(bot.id)
    return null
  }
  const kept = prepared.get(bot.id)
  if (kept?.look === look && kept.icons === icons) {
    return kept.icon
  }
  const stored = await read(bot.id)
  const icon =
    stored && (stored.look === look || stored.look === botSlackIconLegacyLook(look))
      ? {
          version: createHash('sha256').update(stored.png).digest('hex').slice(0, 16),
          png: stored.png.toString('base64')
        }
      : null
  // A missing one is kept as missing too: an icon stored for it bumps the count, so it is read again then.
  prepared.set(bot.id, { look, icons, icon })
  return icon
}
