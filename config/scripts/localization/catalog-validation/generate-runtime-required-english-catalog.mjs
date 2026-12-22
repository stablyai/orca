import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import {
  collectLocalizationReferences,
  reportRawElementTranslationViolations
} from './verify-localization-catalog.mjs'
import { readLocalizationSurface } from './localization-surfaces.mjs'
import { readMergedCatalog, writeMergedCatalog } from './quibo-locale-overlay.mjs'

// i18next resolves CLDR plural suffixes only from catalog, never defaultValue.
const PLURAL_SUFFIX_RE = /_(zero|one|two|few|many|other)$/

function flattenCatalogEntries(value, prefix = '', entries = new Map()) {
  if (typeof value === 'string') {
    entries.set(prefix, value)
    return entries
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return entries
  }
  for (const [key, child] of Object.entries(value)) {
    flattenCatalogEntries(child, prefix ? `${prefix}.${key}` : key, entries)
  }
  return entries
}

// Retain catalog entries when plural-suffixed, lacking literal defaults or differing from any call-site default.
// Catalog wins over defaults; only entries identical at every literal-default call site are redundant in the boot bundle.
// sourceDefaulted keys have no literal call site, but every call passes English a test pins to en.json.
export function collectRuntimeRequiredKeys(catalogEntries, references, sourceDefaulted = []) {
  const literalFallbacksByKey = new Map()
  const dynamicFallbackKeys = new Set()

  for (const reference of references) {
    if (typeof reference.fallback === 'string') {
      const fallbacks = literalFallbacksByKey.get(reference.key) ?? new Set()
      fallbacks.add(reference.fallback)
      literalFallbacksByKey.set(reference.key, fallbacks)
      continue
    }
    dynamicFallbackKeys.add(reference.key)
  }

  const required = new Set()
  for (const [key, value] of catalogEntries) {
    if (PLURAL_SUFFIX_RE.test(key)) {
      required.add(key)
      continue
    }
    const fallbacks = literalFallbacksByKey.get(key)
    if (
      !fallbacks &&
      !dynamicFallbackKeys.has(key) &&
      sourceDefaulted.some((pattern) => pattern.test(key))
    ) {
      continue
    }
    if (!fallbacks || dynamicFallbackKeys.has(key)) {
      required.add(key)
      continue
    }
    if (fallbacks.size !== 1 || !fallbacks.has(value)) {
      required.add(key)
    }
  }
  return required
}

export function buildRuntimeRequiredCatalog(catalogEntries, requiredKeys) {
  const catalog = {}
  for (const key of [...requiredKeys].sort()) {
    const parts = key.split('.')
    let cursor = catalog
    for (const part of parts.slice(0, -1)) {
      cursor[part] ??= {}
      cursor = cursor[part]
    }
    cursor[parts.at(-1)] = catalogEntries.get(key)
  }
  return catalog
}

// Require all needed entries and agreement with en.json, not exact subset equality.
// Formerly required extras only cost bytes; allowing them avoids unrelated key additions invalidating open branches.
export function collectRuntimeRequiredCatalogProblems(catalogEntries, requiredKeys, shipped) {
  const missing = [...requiredKeys].filter((key) => !shipped.has(key)).sort()
  const contradicting = [...shipped.keys()]
    .filter((key) => catalogEntries.get(key) !== shipped.get(key))
    .sort()
  const superfluous = [...shipped.keys()].filter(
    (key) => !requiredKeys.has(key) && catalogEntries.has(key)
  )
  return { missing, contradicting, superfluous }
}

function reportKeys(label, keys) {
  console.error(`${label}:`)
  for (const key of keys.slice(0, 20)) {
    console.error(`  ${key}`)
  }
  if (keys.length > 20) {
    console.error(`  ...and ${keys.length - 20} more`)
  }
}

export async function main(root = process.cwd(), argv = process.argv.slice(2), sharedReferences) {
  const fix = argv.includes('--fix')
  const surface = readLocalizationSurface(argv)
  const catalogEntries = flattenCatalogEntries(
    await readMergedCatalog(root, surface, path.join(root, surface.localesDir, 'en.json'))
  )
  const references =
    sharedReferences ?? (await collectLocalizationReferences(root, surface.sourceRoots))
  if (reportRawElementTranslationViolations(references)) {
    return 1
  }
  const requiredKeys = collectRuntimeRequiredKeys(
    catalogEntries,
    references,
    surface.sourceDefaultedKeys
  )
  const outputPath = path.join(root, surface.runtimeRequiredPath)
  const outputLabel = path.relative(root, outputPath).split(path.sep).join('/')

  if (fix) {
    if (surface.overlayDir) {
      // Orca's file stays, so an entry it ships must also carry the text Quibo shows.
      const base = flattenCatalogEntries(JSON.parse(await fs.readFile(outputPath, 'utf8')))
      for (const key of base.keys()) {
        requiredKeys.add(key)
      }
    }
    const catalog = buildRuntimeRequiredCatalog(catalogEntries, requiredKeys)
    await writeMergedCatalog(root, surface, outputPath, catalog)
    console.log(
      `Wrote ${requiredKeys.size} of ${catalogEntries.size} English entries to ${outputLabel}.`
    )
    return 0
  }

  const shipped = flattenCatalogEntries(await readMergedCatalog(root, surface, outputPath))
  const { missing, contradicting, superfluous } = collectRuntimeRequiredCatalogProblems(
    catalogEntries,
    requiredKeys,
    shipped
  )

  if (missing.length > 0 || contradicting.length > 0) {
    console.error(`${outputLabel} no longer covers en.json.`)
    console.error('')
    if (missing.length > 0) {
      reportKeys(
        'Entries i18next cannot rebuild from a call site default, but that are not shipped',
        missing
      )
    }
    if (contradicting.length > 0) {
      reportKeys('Shipped entries whose text disagrees with en.json', contradicting)
    }
    console.error('')
    console.error(`Run \`${surface.syncRuntimeCatalogCommand}\` to regenerate it.`)
    return 1
  }

  const superfluousNote =
    superfluous.length > 0
      ? `, ${superfluous.length} shipped entry/entries are no longer required (harmless; sync to drop them).`
      : '.'
  console.log(
    `${outputLabel} covers en.json: ${requiredKeys.size} of ${catalogEntries.size} English entries must ship in the boot bundle${superfluousNote}`
  )
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main())
}
