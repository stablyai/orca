import { parseBotAddress } from '../../../../shared/bot-roster'

/** A same-user automation's stable binding key, separate from any bot chat's session identity. */
export function headlessCoordinatorKey(address: string): string | null {
  const name = parseBotAddress(address)
  return name === null ? null : `headless-bot:${name.toLowerCase()}`
}
