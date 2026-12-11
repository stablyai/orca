import { realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { collectKeyLiterals } from '../../localization/source-extraction/verify-localization-extraction.mjs'

// The page draws only the screens it bundles, so its UI-language catalogs keep just the keys those
// screens can name. Native-only screens (shell state, notifications, terminal toolbar settings, …)
// stay in mobile/src/i18n/locales for the app but are not shipped to the page.
// "Can name" is the same evidence verify-mobile-localization holds every catalog key to: a literal
// naming the key or a `t(\`prefix.${…}\`)` head, read from every source module the page bundles.

const PLURAL_FAMILY_RE = /^(.*)_(?:zero|one|two|few|many|other)$/
const SOURCE_INPUT_RE = /\.[cm]?[jt]sx?$/
// esbuild names a plugin's virtual module `namespace:path`; the files they wrap are inputs of their own.
const VIRTUAL_INPUT_RE = /^[\w-]{2,}:/

/** Key evidence from every source module in `metafile`, read from `absWorkingDir`. */
export async function pageCatalogKeyEvidence(metafile, absWorkingDir) {
  const evidence = { literals: new Set(), dynamicPrefixes: new Set() }
  const sources = Object.keys(metafile.inputs).filter(
    (input) =>
      !input.includes('node_modules') &&
      !VIRTUAL_INPUT_RE.test(input) &&
      SOURCE_INPUT_RE.test(input)
  )
  for (const input of sources) {
    collectKeyLiterals(await readFile(resolve(absWorkingDir, input), 'utf8'), evidence)
  }
  return evidence
}

/** Whether the page can name `key`; a named plural form keeps the family's other forms, as in i18next. */
export function catalogKeyFilter({ literals, dynamicPrefixes }) {
  const prefixes = [...dynamicPrefixes]
  const familyOf = (key) => PLURAL_FAMILY_RE.exec(key)?.[1]
  const liveFamilies = new Set([...literals].map(familyOf).filter(Boolean))
  const named = (key) => literals.has(key) || prefixes.some((prefix) => key.startsWith(prefix))
  return (key) => {
    const family = familyOf(key)
    return named(key) || (family !== undefined && (named(family) || liveFamilies.has(family)))
  }
}

/** `catalog` with only the string entries `keep` accepts; groups left empty are dropped. */
export function scopeLocaleCatalog(catalog, keep, prefix = '') {
  const scoped = {}
  for (const [key, value] of Object.entries(catalog)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof value === 'string') {
      if (keep(path)) {
        scoped[key] = value
      }
    } else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const child = scopeLocaleCatalog(value, keep, path)
      if (Object.keys(child).length > 0) {
        scoped[key] = child
      }
    }
  }
  return scoped
}

/** Loads each non-English catalog in `catalogDir` scoped by `keep`; English is the page's inline fallback. */
export function localeCatalogScopePlugin(catalogDir, keep) {
  return {
    name: 'orca-locale-catalog-scope',
    setup(build) {
      // esbuild may hand back the resolved path of a symlinked checkout.
      const dirs = new Set([catalogDir, realpathSync(catalogDir)])
      build.onLoad({ filter: /[\\/]locales[\\/][^\\/]+\.json$/ }, async ({ path }) => {
        if (!dirs.has(dirname(path)) || basename(path) === 'en.json') {
          return undefined
        }
        const catalog = JSON.parse(await readFile(path, 'utf8'))
        return { contents: JSON.stringify(scopeLocaleCatalog(catalog, keep)), loader: 'json' }
      })
    }
  }
}
