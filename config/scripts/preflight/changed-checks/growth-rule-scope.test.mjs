import { expect, it } from 'vitest'
import { isGrowthExempt } from './growth-rule-scope.mjs'

it('exempts the generated declarative bundles, relative or absolute', () => {
  expect(isGrowthExempt('resources/plugins/declarative/orca-runtime.mjs')).toBe(true)
  expect(isGrowthExempt('resources/plugins/declarative/orca-testing.mjs')).toBe(true)
  expect(isGrowthExempt('resources/plugins/declarative/orca-test-hooks.mjs')).toBe(true)
  expect(isGrowthExempt('resources/plugins/declarative/orca-test-register.mjs')).toBe(true)
  expect(isGrowthExempt('/Users/me/orca/resources/plugins/declarative/orca-testing.mjs')).toBe(true)
})

it('leaves hand-written modules next to the bundles to the growth rules', () => {
  expect(isGrowthExempt('resources/plugins/declarative/notes.mjs')).toBe(false)
  expect(isGrowthExempt('resources/plugins/declarative/orca-testing.mjs.txt')).toBe(false)
  expect(isGrowthExempt('src/shared/plugins/declarative/plugin-declarative-tree.ts')).toBe(false)
})

it('keeps the existing test and generated-code exemptions', () => {
  expect(isGrowthExempt('src/shared/rpc-contract/rpc-params-catalog.generated.ts')).toBe(true)
  expect(isGrowthExempt('src/shared/plugins/declarative/testing/testing-tree.ts')).toBe(true)
  expect(isGrowthExempt('src/renderer/src/thing.test.ts')).toBe(true)
})
