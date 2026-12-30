import { realpathSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import ts from 'typescript-api'
import { collectKeyLiterals } from '../../localization/source-extraction/verify-localization-extraction.mjs'
import { sha256Hex } from './mobile-web-bundle-manifest.mjs'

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
      if (keep(path, value)) {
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

// Tables whose callers pass a key's own English as its fallback, so the page need not carry it twice.
const FALLBACK_TABLES = [
  ['src/shared/automations/history/automation-run-failure-copy.ts', 'automations.runFailures.'],
  ['src/shared/agent-session/failures/agent-session-failure-copy.ts', 'session.failure.'],
  ['src/shared/bots/access/bot-access-copy.ts', 'bots.access.'],
  ['src/shared/bots/core/bot-failure-copy.ts', 'bots.failures.'],
  // Rows of { key, fallback }.
  ['src/shared/agent-usage/status-copy/rate-limit-user-facing-error-catalog-a.ts'],
  ['src/shared/agent-usage/status-copy/rate-limit-user-facing-error-catalog-b.ts'],
  ['src/shared/agent-usage/status-copy/rate-limit-user-facing-error-catalog-c.ts']
]

/** Each key's literal English in a copy table: `prefix` + property name, or a row's `key` and `fallback`. */
export function fallbackTableEnglish(sourceText, prefix) {
  const english = new Map()
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const own = new Map()
      for (const property of node.properties) {
        if (ts.isPropertyAssignment(property) && ts.isStringLiteralLike(property.initializer)) {
          own.set(property.name.text, property.initializer.text)
        }
      }
      if (prefix === undefined) {
        if (own.has('key') && own.has('fallback')) {
          english.set(own.get('key'), own.get('fallback'))
        }
      } else {
        own.forEach((value, name) => english.set(`${prefix}${name}`, value))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('copy.ts', sourceText, ts.ScriptTarget.Latest))
  return english
}

/** Loads the English runtime subset without the entries its copy tables already say word for word. */
export function englishRuntimeScopePlugin(mobileDir) {
  return {
    name: 'orca-english-runtime-scope',
    setup(build) {
      build.onLoad({ filter: /[\\/]i18n[\\/]en-runtime-required\.json$/ }, async ({ path }) => {
        const said = new Map()
        for (const [file, prefix] of FALLBACK_TABLES) {
          const text = await readFile(join(mobileDir, '..', file), 'utf8')
          const table = fallbackTableEnglish(text, prefix)
          if (table.size === 0) {
            throw new Error(`orca-english-runtime-scope: no English copy found in ${file}`)
          }
          table.forEach((value, key) => said.set(key, value))
        }
        const catalog = JSON.parse(await readFile(path, 'utf8'))
        const scoped = scopeLocaleCatalog(catalog, (key, value) => said.get(key) !== value)
        return { contents: JSON.stringify(scoped), loader: 'json' }
      })
    }
  }
}

// The same catalogs as JSON for the host to serve one at a time, to shells that skip the chunks;
// English is the page's inline fallback, so it has none.
// `keep` scopes them like the chunks: the same page reads either.
export async function readLocaleCatalogs(directory, keep = null) {
  const names = (await readdir(directory))
    .filter((name) => name.endsWith('.json') && name !== 'en.json')
    .sort()
  return Promise.all(
    names.map(async (name) => {
      // Minify: the host sends and the phone keeps the parsed object, not the source layout.
      const catalog = JSON.parse(await readFile(join(directory, name), 'utf8'))
      const bytes = Buffer.from(
        JSON.stringify(keep ? scopeLocaleCatalog(catalog, keep) : catalog),
        'utf8'
      )
      const sha256 = sha256Hex(bytes)
      return {
        locale: name.slice(0, -'.json'.length),
        bytes,
        path: `catalogs/${sha256}.json`,
        sha256,
        byteLength: bytes.byteLength
      }
    })
  )
}
