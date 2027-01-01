let readEnabled: () => boolean = () => false
let offersLoaded = false

export function setBrowserSignInImportEnabledSource(source: () => boolean): void {
  readEnabled = source
}

/** Settings › Browser can turn the suggestion off everywhere; absent means on. */
export function browserSignInImportEnabled(): boolean {
  return readEnabled()
}

export function markBrowserSignInImportOffersLoaded(): void {
  offersLoaded = true
}

/** Until a browsing page attaches there can be no offers, so listing needn't load that module. */
export function browserSignInImportOffersLoaded(): boolean {
  return offersLoaded
}
