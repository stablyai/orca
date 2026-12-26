import { expect, it } from 'vitest'
import { readModuleExportFacts } from './module-export-facts.mjs'

const usesOf = (text) => readModuleExportFacts('a.tsx', text).uses

it('names what a file reads from another module', () => {
  expect(usesOf(`import d, { a as b, type T } from './m'`)).toEqual([
    ['./m', 'default'],
    ['./m', 'a'],
    ['./m', 'T']
  ])
  expect(usesOf(`export { a as b } from './m'`)).toEqual([['./m', 'a']])
  expect(usesOf(`import * as ns from './m'\nconst x = <p {...ns.a(ns.b)} />`)).toEqual([
    ['./m', 'a'],
    ['./m', 'b']
  ])
  expect(usesOf(`const { a, b: c } = await import('./m')\n`)).toEqual([
    ['./m', 'a'],
    ['./m', 'b']
  ])
  expect(usesOf(`type T = import('./m').A`)).toEqual([['./m', 'A']])
})

it.each([
  `import * as ns from './m'\nuse(ns)`,
  `const m = await import('./m')`,
  `const { a, ...rest } = await import('./m')\n`,
  `const { a, /* why */ b } = await import('./m')\n`,
  `const m = require('./m')`,
  `type M = typeof import('./m')`,
  `new Worker(new URL('./m', import.meta.url))`,
  `export * as m from './m'`
])('assumes every export is read when it cannot tell: %s', (text) => {
  expect(usesOf(text)).toEqual([['./m', '*']])
})

it('does not count a mock as a reader', () => {
  expect(usesOf(`vi.mock('./m', () => ({ a: 1 }))`)).toEqual([])
})
