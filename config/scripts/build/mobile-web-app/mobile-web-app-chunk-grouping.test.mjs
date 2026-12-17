import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

import { ROUTE_ENTRY_NAMESPACE, sharedModulesToMerge } from './mobile-web-app-chunk-grouping.mjs'

const mobileDir = fileURLToPath(new URL('../../../../mobile', import.meta.url))
const ROUTES = 22

// A page split like the real one: an entry, `reach` of 22 routes statically loading a list chunk,
// and a small chunk importing it that only one route loads.
function pageSplit({ listBytes, reach }) {
  const outputs = {
    'dist/entry.js': { bytes: 1000, inputs: { 'web-entry/index.tsx': {} }, imports: [] },
    'dist/list.js': { bytes: listBytes, inputs: { 'src/ListRow.tsx': {} }, imports: [] },
    'dist/spinner.js': {
      bytes: 600,
      inputs: { 'src/Spinner.tsx': {} },
      imports: [{ kind: 'import-statement', path: 'dist/list.js' }]
    }
  }
  for (let route = 0; route < ROUTES; route++) {
    outputs[`dist/route-${String(route)}.js`] = {
      bytes: 100,
      entryPoint: `${ROUTE_ENTRY_NAMESPACE}:route-${String(route)}`,
      inputs: {},
      imports: [
        ...(route < reach ? [{ kind: 'import-statement', path: 'dist/list.js' }] : []),
        ...(route === 0 ? [{ kind: 'import-statement', path: 'dist/spinner.js' }] : [])
      ]
    }
  }
  const inputs = Object.fromEntries(
    ['web-entry/index.tsx', 'src/ListRow.tsx', 'src/Spinner.tsx'].map((input) => [
      input,
      { format: 'esm' }
    ])
  )
  return sharedModulesToMerge({ inputs, outputs }, 'dist/entry.js')
}

const listAndSpinnerModules = [
  resolve(mobileDir, 'src/ListRow.tsx'),
  resolve(mobileDir, 'src/Spinner.tsx')
]

test('a chunk most routes load merges past the size cap, so its small importers merge with it', () => {
  // #65040: ListGroup's chunk, reached by 19 of 22 routes, grew to 18,490 bytes.
  expect(pageSplit({ listBytes: 18_490, reach: 19 })).toEqual(listAndSpinnerModules)
})

test('a chunk few routes load stays split past the size cap, and keeps its importers split', () => {
  expect(pageSplit({ listBytes: 18_490, reach: 3 })).toEqual([])
})

test('a small chunk merges however few routes load it', () => {
  expect(pageSplit({ listBytes: 12_000, reach: 1 })).toEqual(listAndSpinnerModules)
})
