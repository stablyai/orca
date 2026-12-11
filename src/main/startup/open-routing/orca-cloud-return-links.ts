import type { BrowserWindow } from 'electron'
import {
  findOrcaBillingReturnLink,
  ORCA_BILLING_RETURN_CHANNEL
} from '../../../shared/orca-billing'
import {
  findOrcaCloudSetupReturnLink,
  ORCA_CLOUD_SETUP_RETURN_CHANNEL
} from '../../../shared/orca-cloud-setup-link'

/** Hands Orca Cloud's browser round trips back to the open window so it re-reads now. */
export function forwardOrcaCloudReturnLinks(
  argv: readonly string[],
  window: BrowserWindow | null | undefined
): void {
  // Back from Stripe Checkout or the Portal: focus Orca and let the open billing view re-read.
  const billingReturn = findOrcaBillingReturnLink(argv)
  if (billingReturn) {
    window?.webContents.send(ORCA_BILLING_RETURN_CHANNEL, billingReturn)
  }
  // Back from the one-trip setup: focus Orca and let the tracker re-read the session now.
  const setupReturn = findOrcaCloudSetupReturnLink(argv)
  if (setupReturn) {
    window?.webContents.send(ORCA_CLOUD_SETUP_RETURN_CHANNEL, setupReturn)
  }
}
