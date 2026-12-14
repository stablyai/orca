// Personal Weixin is local-first: on by default, and ORCA_WEIXIN_CONNECTOR=0 turns it off.
export const WEIXIN_CONNECTOR_ENV = 'ORCA_WEIXIN_CONNECTOR'

export function isWeixinConnectorEnabled(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
  const raw = env[WEIXIN_CONNECTOR_ENV]?.trim().toLowerCase()
  return raw !== '0' && raw !== 'false'
}

export function weixinConnectorOn(): boolean {
  return isWeixinConnectorEnabled()
}
