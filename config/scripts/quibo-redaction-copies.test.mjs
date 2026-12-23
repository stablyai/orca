import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const read = (name) =>
  readFileSync(new URL(`../../src/packages/${name}/src/redaction.ts`, import.meta.url), 'utf8')

it('redacts secrets by the same rules in the app and in the engine', () => {
  expect(read('quibo')).toBe(read('quibo-engine'))
})
