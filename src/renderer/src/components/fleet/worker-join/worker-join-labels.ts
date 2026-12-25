import type { Translate } from '@/i18n/use-translate'
import { fleetTrustChoice } from '../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import type { HostTrustTier } from '../../../../../shared/orchestration/hosts/host-registry-contract'

/** How agents sign in on a joined host; the same names the Trust dialog uses. */
export function trustTierLabel(t: Translate, tier: HostTrustTier): string {
  return fleetTrustChoice(t, tier).label
}

/** Copies text the user asked for; a refusal of the clipboard shows as a toast by the caller. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await window.api.ui.writeClipboardText(text)
    return true
  } catch {
    return false
  }
}
