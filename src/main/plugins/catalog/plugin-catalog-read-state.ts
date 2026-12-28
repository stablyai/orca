/** The commit this session last read from each catalog URL, and whether blobless, so its uncached
 *  images load when shown. One entry per catalog; `forgetRemovedCatalogs` drops removed ones. */
export const catalogReads = new Map<string, { commit: string; blobless: boolean }>()

/** Catalog URLs found unable to serve single images: a refused blob fetch, or a host that ignores
 *  the filter and sends every blob. Kept across commits so each is downloaded whole at most once. */
export const catalogsWithoutSingleImages = new Set<string>()

/** Whether `commit` of `url` can load its uncached images when shown; undefined when not read yet. */
export function catalogLoadsImagesOnDemand(url: string, commit: string): boolean | undefined {
  if (catalogsWithoutSingleImages.has(url)) {
    return false
  }
  const read = catalogReads.get(url)
  return read?.commit === commit ? read.blobless : undefined
}

export function forgetRemovedCatalogs(registered: ReadonlySet<string>): void {
  for (const url of [...catalogReads.keys(), ...catalogsWithoutSingleImages]) {
    if (!registered.has(url)) {
      catalogReads.delete(url)
      catalogsWithoutSingleImages.delete(url)
    }
  }
}
