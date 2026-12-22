import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { resolve as resolveHook } from './plugin-test-hooks'

const pluginRoot = realpathSync(mkdtempSync(join(tmpdir(), 'orca-plugin-test-')))
let resolve: typeof resolveHook

beforeAll(async () => {
  writeFileSync(join(pluginRoot, 'entry.ts'), '')
  writeFileSync(join(pluginRoot, 'helper.ts'), 'export const value = 1')
  vi.stubEnv('ORCA_PLUGIN_TEST_ROOT', pluginRoot)
  resolve = (await import('./plugin-test-hooks')).resolve
  vi.unstubAllEnvs()
})

afterAll(() => {
  rmSync(pluginRoot, { recursive: true, force: true })
})

it.each([
  ['./helper?v=1', '/helper.ts?v=1'],
  ['./helper?raw=100%', '/helper.ts?raw=100%'],
  ['./helper#hash', '/helper.ts#hash']
])('preserves the URL suffix when resolving %s', async (specifier, expected) => {
  const parentURL = pathToFileURL(join(pluginRoot, 'entry.ts')).href
  const result = await resolve(specifier, { parentURL }, async () => {
    throw new Error('Expected the plugin hook to resolve the import')
  })

  expect(result).toEqual({ url: pathToFileURL(pluginRoot).href + expected, shortCircuit: true })
})
