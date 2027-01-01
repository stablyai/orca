// Pure batching, eligibility filtering, cooldown gating, and durable state encoding for stale
// In-progress item nudges.
import { BOT_ORCA_CLI } from '../turns/bot-orca-cli-command'

export const BOT_IDLE_DIGEST_MAX_ITEMS = 10

export type BotIdleDigestItem = {
  stop: number
  number: number
  title: string
  status: 'working'
  touchedAt: number
}

export type BotIdleDigestState = {
  lastNudgedAt: number | null
}

const DIGEST_PREFIX = 'd:'

/** Parses the compact `idleItems` receipt (`d:<base36-ms>`). Legacy/empty values read as never nudged. */
export function parseIdleDigestState(saved: string | null | undefined): BotIdleDigestState {
  if (!saved || !saved.startsWith(DIGEST_PREFIX)) {
    return { lastNudgedAt: null }
  }
  const raw = saved.slice(DIGEST_PREFIX.length)
  if (!/^[0-9a-z]+$/.test(raw)) {
    return { lastNudgedAt: null }
  }
  const parsed = Number.parseInt(raw, 36)
  return Number.isSafeInteger(parsed) && parsed > 0
    ? { lastNudgedAt: parsed }
    : { lastNudgedAt: null }
}

/** Encodes the digest throttle state within `AgentSessionBotContextKeys`'s 128-char receipt cap. */
export function encodeIdleDigestState(state: BotIdleDigestState): string {
  if (
    state.lastNudgedAt !== null &&
    Number.isSafeInteger(state.lastNudgedAt) &&
    state.lastNudgedAt > 0
  ) {
    return `${DIGEST_PREFIX}${state.lastNudgedAt.toString(36)}`
  }
  return '[]'
}

/** True when nudges are disabled (`null`) or the chat was already nudged within `cooldownMs`. */
export function isIdleDigestThrottled(
  state: BotIdleDigestState,
  now: number,
  cooldownMs: number | null
): boolean {
  if (cooldownMs === null) {
    return true
  }
  return state.lastNudgedAt !== null && cooldownMs > 0 && now - state.lastNudgedAt < cooldownMs
}

/** Keeps only eligible In progress items untouched for at least `cooldownMs`, oldest first. */
export function filterEligibleIdleItems<
  T extends { stop: number; number: number; title: string; status: string; touchedAt: number }
>(items: readonly T[], now: number, cooldownMs: number): BotIdleDigestItem[] {
  const seen = new Set<number>()
  const eligible: BotIdleDigestItem[] = []
  for (const item of items) {
    if (item.status !== 'working' || seen.has(item.number)) {
      continue
    }
    if (cooldownMs > 0 && now - item.touchedAt < cooldownMs) {
      continue
    }
    seen.add(item.number)
    eligible.push({
      stop: item.stop,
      number: item.number,
      title: item.title,
      status: 'working',
      touchedAt: item.touchedAt
    })
  }
  return eligible.toSorted(
    (a, b) => a.touchedAt - b.touchedAt || a.stop - b.stop || a.number - b.number
  )
}

/** Formats one item as a single line or multiple items as ONE concise bounded digest. */
export function formatIdleItemsDigest(
  items: readonly Pick<BotIdleDigestItem, 'number' | 'title'>[],
  cliCommand: string = BOT_ORCA_CLI
): string {
  if (items.length === 1) {
    const [only] = items
    return `[Orca: Item ${only!.number} ${only!.title} is In progress with no live worker or wake-up linked.]`
  }
  const shown = items.slice(0, BOT_IDLE_DIGEST_MAX_ITEMS)
  const more = items.length - shown.length
  const lines = [
    `[Orca: ${items.length} items are In progress with no live worker or wake-up linked (oldest first):`,
    ...shown.map((item) => `- Item ${item.number} ${item.title}`),
    ...(more > 0 ? [`(+${more} more: \`${cliCommand} bot item list\`)`] : [])
  ]
  return `${lines.join('\n')}]`
}
