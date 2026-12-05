import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'rolldown'
import { describe, expect, it } from 'vitest'
import { createMainLocaleSubsetPlugin } from '../../../build-plugins/main-locale-subset'

const REGISTRY = 'src/main/plugins/contributions/plugin-language-pack-registry.ts'
const ENGLISH_CATALOG = resolve('src/renderer/src/i18n/locales/en.json')

type Hook = (...args: string[]) => unknown
type FlatEntry = readonly [path: string, value: string]

function isCatalog(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFlatEntries(value: unknown): value is FlatEntry[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        typeof entry[1] === 'string'
    )
  )
}

function isHook(value: unknown): value is Hook {
  return typeof value === 'function'
}

function hook(value: unknown): Hook | null {
  if (isHook(value)) {
    return value
  }
  if (typeof value === 'object' && value !== null && 'handler' in value && isHook(value.handler)) {
    return value.handler
  }
  return null
}

function countStrings(catalog: unknown): number {
  if (typeof catalog !== 'object' || catalog === null) {
    return 0
  }
  let count = 0
  for (const value of Object.values(catalog)) {
    count += typeof value === 'string' ? 1 : countStrings(value)
  }
  return count
}

function flattenStrings(catalog: Record<string, unknown>, prefix = ''): [string, string][] {
  return Object.entries(catalog).flatMap(([name, value]) => {
    const path = prefix ? `${prefix}.${name}` : name
    if (typeof value === 'string') {
      return [[path, value]]
    }
    if (isCatalog(value)) {
      return flattenStrings(value, path)
    }
    return []
  })
}

function parseLoadedCatalog(code: string): unknown {
  const text = code.startsWith('export default ') ? code.slice('export default '.length) : code
  return JSON.parse(text)
}

function englishImportSpecifier(): string {
  const source = readFileSync(REGISTRY, 'utf8')
  const match = source.match(/import\('([^']*locales\/en\.json[^']*)'\)/)
  if (!match) {
    throw new Error('language pack registry does not import the English catalog')
  }
  return match[1]
}

describe('main locale subset', () => {
  it('measures language-pack coverage against the whole English catalog', async () => {
    const plugin: Plugin = createMainLocaleSubsetPlugin()
    const buildStart = hook(plugin.buildStart)
    const resolveId = hook(plugin.resolveId)
    const load = hook(plugin.load)
    if (!buildStart || !load) {
      throw new Error('locale subset plugin is missing buildStart or load')
    }
    const context = { meta: { watchMode: false }, addWatchFile() {} }
    await buildStart.call(context)

    const subsetCode = await load.call(context, ENGLISH_CATALOG)
    if (typeof subsetCode !== 'string') {
      throw new Error('menu locale import was not subset')
    }
    const subsetCount = countStrings(parseLoadedCatalog(subsetCode))
    const fullEntries = flattenStrings(JSON.parse(readFileSync(ENGLISH_CATALOG, 'utf8')))
    const fullCount = fullEntries.length
    expect(subsetCount).toBeGreaterThan(0)
    expect(subsetCount).toBeLessThan(fullCount)

    const specifier = englishImportSpecifier()
    const query = specifier.includes('?') ? `?${specifier.slice(specifier.indexOf('?') + 1)}` : ''
    const resolved = resolveId ? await resolveId.call(context, specifier) : null
    const resolvedId = typeof resolved === 'string' ? resolved : `${ENGLISH_CATALOG}${query}`
    const coverageCode = await load.call(context, resolvedId)
    if (typeof coverageCode !== 'string') {
      throw new Error('language-pack English import produced no catalog')
    }
    const parsedEntries = parseLoadedCatalog(coverageCode)
    if (!isFlatEntries(parsedEntries)) {
      throw new Error('language-pack English import did not produce flat path/value entries')
    }
    const coverageEntries = parsedEntries
    expect(coverageEntries).toHaveLength(fullCount)
    expect(new Map(coverageEntries)).toEqual(new Map(fullEntries))
  })
})
