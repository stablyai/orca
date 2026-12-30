// WeCom is on by default, signed in or not. Set ORCA_WECOM_CONNECTOR=0 (or false) to turn it off on
// this host; the cloud cannot switch it off yet.
export const WECOM_CONNECTOR_ENV = 'ORCA_WECOM_CONNECTOR'

export function isWeComConnectorEnabled(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
  const raw = env[WECOM_CONNECTOR_ENV]?.trim().toLowerCase()
  return raw !== '0' && raw !== 'false'
}

export const wecomConnectorOn = (): boolean => isWeComConnectorEnabled()
