import type { Href } from 'expo-router'
import type { HostCatalogEntry } from '../../host-catalog/host-profile'

/** Pairs a computer the sign-in opened again, without a code. */
export function renewComputer(
  router: { push: (href: Href) => void },
  { publicKeyB64 }: Pick<HostCatalogEntry, 'publicKeyB64'>
): void {
  router.push({ pathname: '/open-computer', params: { key: publicKeyB64, renew: '1' } })
}
