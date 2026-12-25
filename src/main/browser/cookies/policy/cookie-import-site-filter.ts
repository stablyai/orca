import { cookieImportSite } from '../../../../shared/browser/cookies/cookie-import-sites'

/** Null imports every site; otherwise keeps cookies whose domain belongs to one of `sites`. */
export function cookieImportSiteFilter(
  sites: readonly string[] | undefined
): ((domain: string) => boolean) | null {
  if (!sites) {
    return null
  }
  const wanted = new Set(sites)
  const bySourceDomain = new Map<string, boolean>()
  return (domain) => {
    let inScope = bySourceDomain.get(domain)
    if (inScope === undefined) {
      const site = cookieImportSite(domain)
      inScope = site !== null && wanted.has(site)
      bySourceDomain.set(domain, inScope)
    }
    return inScope
  }
}
