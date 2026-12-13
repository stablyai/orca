// Telegram is on by default. Set ORCA_TELEGRAM_CONNECTOR=0 (or false) to turn it off explicitly.
export const TELEGRAM_CONNECTOR_ENV = 'ORCA_TELEGRAM_CONNECTOR'

export function isTelegramConnectorEnabled(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
  const raw = env[TELEGRAM_CONNECTOR_ENV]?.trim().toLowerCase()
  return raw !== '0' && raw !== 'false'
}

export function telegramConnectorOn(): boolean {
  return isTelegramConnectorEnabled()
}
