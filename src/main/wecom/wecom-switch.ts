// Switch for local WeCom connector: on by default, or ORCA_WECOM_CONNECTOR=0 to turn off.
export const WECOM_CONNECTOR_ENV = 'ORCA_WECOM_CONNECTOR'

export function wecomConnectorOn(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
  const raw = env[WECOM_CONNECTOR_ENV]?.trim().toLowerCase()
  return raw !== '0' && raw !== 'false'
}

const listeners = new Set<(on: boolean) => void>()

export function onWeComConnectorSwitched(listener: (on: boolean) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
