import type { RouteHandoff } from '../navigation/route-handoff'
import { handOffPastedPairingCode } from './pasted-pairing-code'

/** Opens the scan screen on a code pasted in Feed. */
export function openPairingWithCode(code: string, router: Pick<RouteHandoff, 'push'>): void {
  handOffPastedPairingCode(code)
  router.push('/pair-scan')
}
