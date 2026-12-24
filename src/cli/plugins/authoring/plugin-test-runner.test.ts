import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { pluginTestingFiles, runPluginTests } from './plugin-test-runner'

// The launcher sets this before the CLI loads; the CLI consumes it at load.
const appRoot = vi.hoisted(() => {
  const root = '/Applications/Orca.app/Contents/Resources/app.asar.unpacked'
  process.env.ORCA_CLI_APP_ROOT = root
  return root
})

vi.mock('../../../shared/runtime/bun-compiled-executable', () => ({
  isBunCompiledExecutable: () => true
}))

// #70680: a compiled runtime's __dirname names the CI checkout, not the installed app.
it('loads the testing files from the app the launcher names in a compiled runtime', () => {
  expect(pluginTestingFiles().register).toBe(
    join(appRoot, 'resources', 'plugins', 'declarative', 'orca-test-register.mjs')
  )
  expect(process.env.ORCA_CLI_APP_ROOT).toBeUndefined()
})

const fixtureDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-plugin-runner-')))
const loaderFile = join(fixtureDir, 'user-loader.mjs')
const checkoutRoot = resolve('.')

beforeAll(() => {
  writeFileSync(join(fixtureDir, 'dep.ts'), "export const v: string = 'real'\n")
  writeFileSync(
    loaderFile,
    "import { registerHooks } from 'node:module'\n" +
      "registerHooks({ resolve: (s, c, next) => (s === './dep' ? { url: \"data:text/javascript,export const v='loader'\", shortCircuit: true } : next(s, c)) })\n"
  )
  writeFileSync(
    join(fixtureDir, 'loader.test.ts'),
    "import test from 'node:test'\nimport assert from 'node:assert/strict'\n" +
      "test('loader', async () => { assert.equal((await import('./dep')).v, 'loader') })\n"
  )
  writeFileSync(
    join(fixtureDir, 'plain.test.ts'),
    "import test from 'node:test'\nimport assert from 'node:assert/strict'\n" +
      "test('plain', async () => { assert.equal((await import('./dep')).v, 'real') })\n"
  )
})

afterAll(() => {
  rmSync(fixtureDir, { recursive: true, force: true })
})

it('runs user NODE_OPTIONS --import sync loaders ahead of Orca hooks', async () => {
  const result = await runPluginTests({
    dir: fixtureDir,
    files: ['loader.test.ts'],
    appRoot: checkoutRoot,
    quietStdout: true,
    node: {
      program: process.execPath,
      env: { NODE_OPTIONS: `--import=${pathToFileURL(loaderFile).href}` },
      source: 'system',
      version: process.version
    }
  })

  expect(result.code).toBe(0)
})

it('falls back to --import when NODE_OPTIONS sets --no-require-module', async () => {
  const result = await runPluginTests({
    dir: fixtureDir,
    files: ['plain.test.ts'],
    appRoot: checkoutRoot,
    quietStdout: true,
    node: {
      program: process.execPath,
      env: { NODE_OPTIONS: '--no-require-module' },
      source: 'system',
      version: process.version
    }
  })

  expect(result.code).toBe(0)
})
