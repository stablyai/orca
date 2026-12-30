export const MAX_WINDOWS_ACTIVE_PROCESS_LIMIT = 0xffff_ffff

let configuredActiveProcessLimit: number | null = null

export function setConfiguredPtyActiveProcessLimit(limit: number): boolean {
  if (!Number.isInteger(limit) || limit <= 0 || limit > MAX_WINDOWS_ACTIVE_PROCESS_LIMIT) {
    return false
  }
  configuredActiveProcessLimit = limit
  return true
}

export function getPtyActiveProcessLimit(): number | null {
  return configuredActiveProcessLimit
}
