import { execFileSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { blobId, packFacts, unpackFacts } from './module-export-facts-cache.mjs'
import { readModuleExportFacts } from './module-export-facts.mjs'

it('returns from the cache every export and read the scan found', () => {
  const text = [
    "import def, { a, b as c } from './x'",
    "import * as ns from './y'",
    "export * from './z'",
    "export { d as e } from './w'",
    'const local = ns.member',
    'export { local as renamed, def as default }',
    'export const own = [a, c]'
  ].join('\n')
  const { exports, uses, stars } = readModuleExportFacts('m.ts', text)
  expect(uses.length).toBeGreaterThan(4)
  const cached = unpackFacts(JSON.parse(JSON.stringify(packFacts({ exports, uses, stars }))))
  expect(cached.exports).toEqual(exports.map(({ name, local }) => ({ name, local })))
  expect(new Set(cached.uses.map(String))).toEqual(new Set(uses.map(String)))
  expect(cached.stars).toEqual(stars)
})

it("matches Git's blob id, so committing a file keeps its cache key", () => {
  const text = 'export const é = 1\n'
  const git = execFileSync('git', ['hash-object', '--stdin'], { input: text, encoding: 'utf8' })
  expect(blobId(text)).toBe(git.trim())
})
