// The addresses an OAuth endpoint stands for, so an app on the public internet can't point Orca's
// token requests into the user's own network.
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

/** Every address a host name resolves to; tests inject their own. */
export type AddressLookup = (hostname: string) => Promise<readonly string[]>

export const systemAddressLookup: AddressLookup = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map((answer) => answer.address)

/** The addresses a URL's host stands for: itself when it's an IP address, else what it resolves to. */
export async function hostAddresses(url: URL, resolve: AddressLookup): Promise<readonly string[]> {
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1')
  return isIP(host) ? [host] : await resolve(host)
}
