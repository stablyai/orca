const addressKey = (address: string | null | undefined): string =>
  address?.trim().toLowerCase() ?? ''

/**
 * What stays in sight under an account's name in the account list; the rest is on hover.
 * An address saved twice keeps its whole second line: only that tells the two apart.
 */
export function accountRowNotes(
  addresses: readonly (string | null | undefined)[]
): (
  address: string | null | undefined,
  detail: string | null | undefined,
  note: string | null | undefined
) => string | null {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const key of addresses.map(addressKey)) {
    ;(seen.has(key) ? repeated : seen).add(key)
  }
  return (address, detail, note) => {
    const key = addressKey(address)
    return (key && repeated.has(key) ? detail : note) || null
  }
}
