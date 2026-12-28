import { parseBotAddress } from '../../../../shared/bot-roster'

// The second colon keeps a bot named like a terminal leaf from ever matching a real pane key.
export const HEADLESS_COORDINATOR_KEY_PREFIX = 'headless-bot::'

/** A same-user automation's stable binding key, separate from any bot chat's session identity. */
export function headlessCoordinatorKey(address: string): string | null {
  const name = parseBotAddress(address)
  return name === null ? null : `${HEADLESS_COORDINATOR_KEY_PREFIX}${name.toLowerCase()}`
}
