// Bun.build plugin mirroring config/build-plugins/main-locale-subset.ts for Bun AOT targets that bundle main-i18n.
import { readFile } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const KEY_SOURCE_ROOTS = ['src/main', 'src/shared']
const PLURAL_SUFFIX_RE = /_(?:zero|one|two|few|many|other)$/

function isMainLocaleCatalog(localesDir, filePath) {
  if (!filePath.endsWith('.json')) {
    return false
  }
  const rel = relative(localesDir, filePath)
  return !rel.startsWith('..') && !rel.includes(sep)
}

function isNamed(key, evidence) {
  return (
    evidence.literals.has(key.replace(PLURAL_SUFFIX_RE, '')) ||
    [...evidence.dynamicPrefixes].some((prefix) => key.startsWith(prefix))
  )
}

function pickNamedEntries(catalog, evidence, prefix = '') {
  const picked = {}
  for (const [name, value] of Object.entries(catalog)) {
    const key = prefix ? `${prefix}.${name}` : name
    if (typeof value === 'string') {
      if (isNamed(key, evidence)) {
        picked[name] = value
      }
      continue
    }
    const child = pickNamedEntries(value, evidence, key)
    if (Object.keys(child).length > 0) {
      picked[name] = child
    }
  }
  return picked
}

async function collectMainLocaleEvidence(root) {
  const scriptUrl = (name) => pathToFileURL(resolve(root, 'config/scripts', name)).href
  const [catalogScript, extractionScript] = await Promise.all([
    import(scriptUrl('localization/catalog-validation/verify-localization-catalog.mjs')),
    import(scriptUrl('localization/source-extraction/verify-localization-extraction.mjs'))
  ])
  const collected = { literals: new Set(), dynamicPrefixes: new Set() }
  for (const sourceRoot of KEY_SOURCE_ROOTS) {
    for (const file of await catalogScript.collectSourceFiles(root, resolve(root, sourceRoot))) {
      extractionScript.collectKeyLiterals(await readFile(file, 'utf8'), collected)
    }
  }
  return {
    literals: new Set([...collected.literals].map((key) => key.replace(PLURAL_SUFFIX_RE, ''))),
    dynamicPrefixes: collected.dynamicPrefixes
  }
}

/** Prunes bundled main-process locale catalogs to main/shared keys and parses them lazily via JSON.parse. */
export async function createBunAotMainLocaleSubsetPlugin(root) {
  const localesDir = resolve(root, 'src/renderer/src/i18n/locales')
  const evidence = await collectMainLocaleEvidence(root)
  return {
    name: 'orca-bun-aot-main-locale-subset',
    setup(build) {
      build.onLoad(
        { filter: /[\\/]src[\\/]renderer[\\/]src[\\/]i18n[\\/]locales[\\/][^\\/]+\.json$/ },
        async ({ path }) => {
          if (!isMainLocaleCatalog(localesDir, path)) {
            return undefined
          }
          const catalog = JSON.parse(await readFile(path, 'utf8'))
          const jsonText = JSON.stringify(pickNamedEntries(catalog, evidence))
          return {
            // Avoid compiling large static locale dictionaries into native AOT property-assignment code.
            contents: `export default JSON.parse(${JSON.stringify(jsonText)});`,
            loader: 'js'
          }
        }
      )
    }
  }
}
