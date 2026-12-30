export type ComputerSidecarResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: { code: string; message: string } }

export function isSidecarResponse(message: unknown): message is ComputerSidecarResponse {
  if (!message || typeof message !== 'object') {
    return false
  }
  const record = message as Record<string, unknown>
  return typeof record.id === 'number' && typeof record.ok === 'boolean'
}

/**
 * Checks a request passes before it is sent; a throw from either refuses it. `admit` runs at the front
 * of the queue and may wait. `beforeSend` runs once the sidecar is up, in the same turn the request is sent.
 */
export type SidecarGates = { admit?: () => Promise<void>; beforeSend?: () => void }
