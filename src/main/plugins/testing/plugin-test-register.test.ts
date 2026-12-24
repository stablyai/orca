import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'

const register = pathToFileURL(resolve('resources/plugins/declarative/orca-test-register.mjs')).href
const pluginRoot = realpathSync(mkdtempSync(join(tmpdir(), 'orca-plugin-register-')))
const { NODE_OPTIONS: _, ...cleanEnv } = process.env

const runWithRegister = (args: string[]) =>
  spawnSync(process.execPath, args, {
    cwd: pluginRoot,
    env: { ...cleanEnv, ORCA_PLUGIN_TEST_ROOT: pluginRoot },
    encoding: 'utf8'
  })

beforeAll(() => {
  const dependency = join(pluginRoot, 'node_modules', 'installed')
  mkdirSync(dependency, { recursive: true })
  writeFileSync(join(dependency, 'index.js'), '')
  writeFileSync(join(pluginRoot, 'legacy.cjs'), "module.exports = typeof require('path').join")
  writeFileSync(join(pluginRoot, 'entry.ts'), "import './legacy.cjs'\nawait import('installed')")
  writeFileSync(join(pluginRoot, 'helper.ts'), 'export const value: number = 42\n')
  writeFileSync(join(pluginRoot, 'uses-helper.ts'), "export { value } from './helper'\n")
  writeFileSync(
    join(pluginRoot, 'prepend-condition.ts'),
    [
      "import { registerHooks } from 'node:module'",
      "registerHooks({ resolve: (s, c, next) => next(s, { ...c, conditions: ['development', ...c.conditions] }) })",
      "const mod = await import('./legacy.cjs')",
      "if (mod.default !== 'function') throw new Error('unexpected')"
    ].join('\n')
  )
  writeFileSync(
    join(pluginRoot, 'mock-builtins.ts'),
    [
      "import fs from 'node:fs'",
      "import path from 'node:path'",
      "import { syncBuiltinESMExports } from 'node:module'",
      "import { mock } from 'node:test'",
      "mock.method(path, 'join', () => '/fake')",
      "mock.method(fs, 'existsSync', () => false)",
      'syncBuiltinESMExports()',
      "const { value } = await import('./uses-helper.ts')",
      'process.stdout.write(String(value))'
    ].join('\n')
  )
})

afterAll(() => {
  rmSync(pluginRoot, { recursive: true, force: true })
})

it('refuses package imports but not require() under custom import and require conditions', () => {
  const result = runWithRegister([
    '--conditions=require',
    '--conditions=import',
    '--import',
    register,
    'entry.ts'
  ])

  expect(result.stderr).toContain('entry.ts: cannot import "installed"')
  expect(result.stderr).not.toContain('DEP0205')
  expect(result.status).toBe(1)
})

it('allows require() when another hook prepends a condition', () => {
  const result = runWithRegister(['--import', register, 'prepend-condition.ts'])

  expect(result.stderr).not.toContain('DEP0205')
  expect(result.status).toBe(0)
})

it('keeps resolving when a test mocks path and fs builtins', () => {
  const result = runWithRegister(['--import', register, 'mock-builtins.ts'])

  expect(result.stdout).toBe('42')
  expect(result.stderr).not.toContain('DEP0205')
  expect(result.status).toBe(0)
})
