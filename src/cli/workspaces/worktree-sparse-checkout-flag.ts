import { getPresentNonBlankRepeatedStringFlag } from '../arguments/flags'

// The host normalizes and validates the folders; a blank one must fail, not widen to a full checkout.
export function getSparseCheckoutFlag(flags: Map<string, string | boolean>): {
  sparseCheckout?: { directories: string[] }
} {
  const directories = getPresentNonBlankRepeatedStringFlag(flags, 'sparse')
  return directories.length > 0 ? { sparseCheckout: { directories } } : {}
}
