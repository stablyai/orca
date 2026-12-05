import { readFile } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Plugin } from 'rolldown'

// Main only localizes menus, dialogs and notifications; whole renderer catalogs cost ~1 MB per locale.
const LOCALES_DIR = resolve('src/renderer/src/i18n/locales')
const KEY_SOURCE_ROOTS = ['src/main', 'src/shared']
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts'])
const PLURAL_SUFFIX_RE = /_(?:zero|one|two|few|many|other)$/
// Main locale imports are subset; language-pack coverage uses flat English entries to avoid startup traversal.
const ENGLISH_CATALOG_ENTRIES_ID = '\0orca-english-catalog-entries'
const ENGLISH_CATALOG_ENTRIES_SUFFIX = 'locales/en.json?entries'

type KeyEvidence = { literals: Set<string>; dynamicPrefixes: Set<string> }
type Catalog = Record<string, unknown>
type CatalogScript = { collectSourceFiles: (root: string, dir: string) => Promise<string[]> }
type ExtractionScript = {
  collectKeyLiterals: (source: string, evidence: KeyEvidence) => KeyEvidence
}

function scriptUrl(name: string): string {
  return pathToFileURL(resolve('config/scripts', name)).href
}

function isEnglishCatalogEntries(id: string): boolean {
  return id === ENGLISH_CATALOG_ENTRIES_ID || id.endsWith(ENGLISH_CATALOG_ENTRIES_SUFFIX)
}

function isLocaleCatalog(id: string): boolean {
  if (isEnglishCatalogEntries(id)) {
    return false
  }
  const relativePath = relative(LOCALES_DIR, id)
  return !relativePath.startsWith('..') && !relativePath.includes(sep) && id.endsWith('.json')
}

function isCatalog(value: unknown): value is Catalog {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function flattenEnglishCatalog(catalog: Catalog): [string, string][] {
  const entries: [string, string][] = []
  const pending: [string, Catalog][] = [['', catalog]]
  while (pending.length > 0) {
    const [prefix, node] = pending.pop()!
    for (const [name, value] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${name}` : name
      if (typeof value === 'string') {
        entries.push([path, value])
      } else if (isCatalog(value)) {
        pending.push([path, value])
      }
    }
  }
  return entries
}

function isNamed(key: string, evidence: KeyEvidence): boolean {
  // Literals are stored without plural suffixes, so key_few ships whenever key_one is named.
  return (
    evidence.literals.has(key.replace(PLURAL_SUFFIX_RE, '')) ||
    [...evidence.dynamicPrefixes].some((prefix) => key.startsWith(prefix))
  )
}

function pickNamedEntries(catalog: Catalog, evidence: KeyEvidence, prefix = ''): Catalog {
  const picked: Catalog = {}
  for (const [name, value] of Object.entries(catalog)) {
    const key = prefix ? `${prefix}.${name}` : name
    if (typeof value === 'string') {
      if (isNamed(key, evidence)) {
        picked[name] = value
      }
      continue
    }
    if (!isCatalog(value)) {
      continue
    }
    const child = pickNamedEntries(value, evidence, key)
    if (Object.keys(child).length > 0) {
      picked[name] = child
    }
  }
  return picked
}

function stripPluralLiterals(evidence: KeyEvidence): KeyEvidence {
  return {
    literals: new Set([...evidence.literals].map((key) => key.replace(PLURAL_SUFFIX_RE, ''))),
    dynamicPrefixes: evidence.dynamicPrefixes
  }
}

/** Ships main only the catalog keys main-process source names; missing keys fall back to English. */
export function createMainLocaleSubsetPlugin(): Plugin {
  let evidence: KeyEvidence | undefined
  let collectKeyLiterals: ExtractionScript['collectKeyLiterals'] | undefined

  return {
    name: 'orca-main-locale-subset',
    async buildStart() {
      // Watch builds skip subsetting so keys added during dev are never stale.
      if (this.meta.watchMode) {
        evidence = undefined
        return
      }
      // Runtime URLs keep the CLI scripts (top-level await) out of the CommonJS config bundle.
      const [catalogScript, extractionScript]: [CatalogScript, ExtractionScript] =
        await Promise.all([
          import(scriptUrl('localization/catalog-validation/verify-localization-catalog.mjs')),
          import(scriptUrl('localization/source-extraction/verify-localization-extraction.mjs'))
        ])
      collectKeyLiterals = extractionScript.collectKeyLiterals
      const collected: KeyEvidence = { literals: new Set(), dynamicPrefixes: new Set() }
      for (const sourceRoot of KEY_SOURCE_ROOTS) {
        for (const file of await catalogScript.collectSourceFiles(
          process.cwd(),
          resolve(sourceRoot)
        )) {
          collectKeyLiterals(await readFile(file, 'utf8'), collected)
        }
      }
      evidence = stripPluralLiterals(collected)
    },
    resolveId(source) {
      if (source.endsWith(ENGLISH_CATALOG_ENTRIES_SUFFIX)) {
        return ENGLISH_CATALOG_ENTRIES_ID
      }
      return null
    },
    async load(id) {
      if (isEnglishCatalogEntries(id)) {
        const englishPath = join(LOCALES_DIR, 'en.json')
        this.addWatchFile(englishPath)
        const english: Catalog = JSON.parse(await readFile(englishPath, 'utf8'))
        return `export default ${JSON.stringify(flattenEnglishCatalog(english))}`
      }
      if (!evidence || !isLocaleCatalog(id)) {
        return null
      }
      const catalog: Catalog = JSON.parse(await readFile(id, 'utf8'))
      return JSON.stringify(pickNamedEntries(catalog, evidence))
    },
    async buildEnd(error) {
      if (error || !evidence || !collectKeyLiterals) {
        return
      }
      // Bundled modules outside the scanned roots must not name keys the subset dropped.
      const outside: KeyEvidence = { literals: new Set(), dynamicPrefixes: new Set() }
      for (const id of this.getModuleIds()) {
        const relativePath = relative(process.cwd(), id)
        if (
          isAbsolute(id) &&
          !relativePath.startsWith('..') &&
          !relativePath.split(sep).includes('node_modules') &&
          SOURCE_EXTENSIONS.has(extname(id)) &&
          !KEY_SOURCE_ROOTS.some((root) => relativePath.startsWith(join(root, sep)))
        ) {
          collectKeyLiterals(await readFile(id, 'utf8'), outside)
        }
      }
      const english: Catalog = JSON.parse(await readFile(join(LOCALES_DIR, 'en.json'), 'utf8'))
      const outsideNames = stripPluralLiterals(outside)
      const shipped = evidence
      const dropped = catalogKeys(english).filter(
        (key) => isNamed(key, outsideNames) && !isNamed(key, shipped)
      )
      if (dropped.length > 0) {
        this.error(
          `Main bundles modules outside ${KEY_SOURCE_ROOTS.join(', ')} that name localization keys; add their directory to KEY_SOURCE_ROOTS: ${dropped.join(', ')}`
        )
      }
    }
  }
}

function catalogKeys(catalog: Catalog, prefix = ''): string[] {
  return Object.entries(catalog).flatMap(([name, value]) => {
    const key = prefix ? `${prefix}.${name}` : name
    if (typeof value === 'string') {
      return [key]
    }
    return isCatalog(value) ? catalogKeys(value, key) : []
  })
}
