import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

/** Desktop-only: the openshell CLI runs beside the desktop, and web clients have no ephemeralVm API. */
export function openShellAvailable(): boolean {
  return !isWebClientLocation()
}
