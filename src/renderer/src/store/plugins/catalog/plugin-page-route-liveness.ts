/**
 * Whether a plugin page route (a panel tab key) is offered by the approved plugin list right now. The plugin
 * catalog registers the check when it loads. Why a registration, not an import: the navigation history slice is
 * part of the app store, and the catalog's own imports lead back to that store.
 */
let offersPluginPage: (tabKey: string) => boolean = () => false

export function registerPluginPageRouteLiveness(check: (tabKey: string) => boolean): void {
  offersPluginPage = check
}

/** False until the catalog has loaded: an unlisted page is never live. */
export function isPluginPageRouteLive(tabKey: string): boolean {
  return offersPluginPage(tabKey)
}
