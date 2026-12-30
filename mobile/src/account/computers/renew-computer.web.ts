import type { HostCatalogEntry } from '../../host-catalog/host-profile'
import { askApp } from '../../mobile-web-shell/bridge/app-page/page-app-settings'

/** The app holds the key this needs. */
export function renewComputer(_router: unknown, { id }: Pick<HostCatalogEntry, 'id'>): void {
  void askApp({ action: 'renew-computer', hostId: id }).catch(() => undefined)
}
