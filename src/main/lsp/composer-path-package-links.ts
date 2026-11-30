import { readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'

const MAX_VENDOR_ENTRIES = 5_000

function insideProject(rootPath: string, target: string): boolean {
  const rel = relative(rootPath, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * vendor/<vendor>/<package> links that point back into the project, as Composer path
 * repositories create them. Indexing both copies doubles every definition in the package.
 */
export async function findInProjectVendorLinks(rootPath: string): Promise<string[]> {
  const vendorDir = join(rootPath, 'vendor')
  const vendors = await readdir(vendorDir, { withFileTypes: true }).catch(() => [])
  const links: string[] = []
  const root = await realpath(rootPath).catch(() => rootPath)
  let seen = 0
  for (const vendor of vendors) {
    if (!vendor.isDirectory()) {
      continue
    }
    const packages = await readdir(join(vendorDir, vendor.name), { withFileTypes: true }).catch(
      () => []
    )
    for (const pkg of packages) {
      if (++seen > MAX_VENDOR_ENTRIES) {
        return links
      }
      if (!pkg.isSymbolicLink()) {
        continue
      }
      const linkPath = join(vendorDir, vendor.name, pkg.name)
      const target = await realpath(linkPath).catch(() => null)
      // Why: a link to a folder outside the project is the only copy the server can see.
      if (target && insideProject(root, target) && !insideProject(join(root, 'vendor'), target)) {
        links.push(relative(rootPath, linkPath).split(sep).join('/'))
      }
    }
  }
  return links
}
