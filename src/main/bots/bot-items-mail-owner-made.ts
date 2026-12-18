import { fenceQuotedText, inlineUntrusted } from '../../shared/quoted-text-fence'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

/** Formats an owner-created item's description and Done means for the wake mail. */
export function ownerMadeMailDetails(event: BotItemEventRecord): string {
  const description =
    typeof event.data.description === 'string' ? event.data.description.trim() : ''
  const doneMeans = typeof event.data.doneMeans === 'string' ? event.data.doneMeans.trim() : ''
  const parts: string[] = []
  if (description) {
    parts.push(`\n${fenceQuotedText(description)}`)
  }
  if (doneMeans) {
    parts.push(`\n  Done means: ${inlineUntrusted(doneMeans, 400)}`)
  }
  return parts.join('')
}

/** Guidance sentence when the owner created an item and asked the bot to start now. */
export function ownerMadeMailNextStep(item: Pick<BotItemRecord, 'number' | 'title'>): string {
  return `Your owner created item #${item.number} "${inlineUntrusted(item.title)}" for you and asked you to start now. Read its full context with \`orca bot item show ${item.number}\`, start working on it, and keep its status and activity current.`
}
