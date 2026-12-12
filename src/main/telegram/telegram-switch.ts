// Feature switch for the Telegram connector. Defaults OFF until explicitly enabled.
export const TELEGRAM_CONNECTOR_ENV = 'ORCA_TELEGRAM_CONNECTOR'

export function isTelegramConnectorEnabled(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
  const raw = env[TELEGRAM_CONNECTOR_ENV]?.trim().toLowerCase()
  return raw === '1' || raw === 'true'
}

export function telegramConnectorOn(): boolean {
  return isTelegramConnectorEnabled()
}
