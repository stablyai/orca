import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'

const register = pathToFileURL(resolve('resources/plugins/declarative/orca-test-register.mjs')).href
const pluginRoot = realpathSync(mkdtempSync(join(tmpdir(), 'orca-plugin-register-')))
const { NODE_OPTIONS: _, ...cleanEnv } = process.env

const runWithRegister = (args: string[], extraEnv: Record<string, string> = {}) =>
  spawnSync(process.execPath, args, {
    cwd: pluginRoot,
    env: { ...cleanEnv, ORCA_PLUGIN_TEST_ROOT: pluginRoot, ...extraEnv },
    encoding: 'utf8'
  })

beforeAll(() => {
  const dependency = join(pluginRoot, 'node_modules', 'installed')
  mkdirSync(dependency, { recursive: true })
  writeFileSync(join(dependency, 'index.js'), '')
  writeFileSync(join(pluginRoot, 'legacy.cjs'), "module.exports = typeof require('path').join")
  writeFileSync(
    join(pluginRoot, 'entry.ts'),
    [
      "import './legacy.cjs'",
      "try { await import('installed') } catch (error) { process.stdout.write(String(error)) }"
    ].join('\n')
  )
  writeFileSync(join(pluginRoot, 'helper.ts'), 'export const value: number = 42\n')
  writeFileSync(join(pluginRoot, 'uses-helper.ts'), "export { value } from './helper'\n")
  writeFileSync(join(pluginRoot, 'target.ts'), "export const label: string = 'original'\n")
  writeFileSync(join(pluginRoot, 'view.tsx'), "export const view = () => 'orig-tsx'\n")
  writeFileSync(
    join(pluginRoot, 'pkg-source.ts'),
    "import v from 'virtual-pkg'\nexport default v\n"
  )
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
      "mock.method(fs, 'readFileSync', () => 'export const value = 0')",
      'syncBuiltinESMExports()',
      'const origFind = Array.prototype.find',
      'Array.prototype.find = () => undefined',
      'try {',
      "  const { value } = await import('./uses-helper.ts')",
      '  process.stdout.write(String(value))',
      '} finally {',
      '  Array.prototype.find = origFind',
      '}'
    ].join('\n')
  )
  writeFileSync(
    join(pluginRoot, 'async-loader.mjs'),
    [
      'export async function resolve(s, c, next) {',
      "  if (s === './helper') return { url: 'data:text/javascript,export const value = 99', shortCircuit: true }",
      "  if (s === 'virtual-pkg') return { url: 'data:text/javascript,export default \"mock-pkg\"', shortCircuit: true }",
      '  return next(s, c)',
      '}',
      'export async function load(u, c, next) {',
      '  const r = await next(u, c)',
      "  if (u.endsWith('target.ts')) return { ...r, source: String(r.source).replace('original', 'transformed') }",
      "  if (u.endsWith('view.tsx')) return { ...r, source: String(r.source).replace('orig-tsx', 'transformed-tsx') }",
      '  return r',
      '}'
    ].join('\n')
  )
  writeFileSync(
    join(pluginRoot, 'register-in-test.ts'),
    [
      "import { register } from 'node:module'",
      "register('./async-loader.mjs', import.meta.url)",
      "const { value } = await import('./helper')",
      "const { label } = await import('./target.ts')",
      "const { view } = await import('./view.tsx')",
      "const pkg = (await import('./pkg-source.ts')).default",
      'process.stdout.write(`${value}:${label}:${view()}:${pkg}`)'
    ].join('\n')
  )
  writeFileSync(
    join(pluginRoot, 'sync-loader.cjs'),
    "const { registerHooks } = require('node:module')\n" +
      "registerHooks({ resolve: (s, c, next) => (s === './helper' ? { url: 'data:text/javascript,export const value = 77', shortCircuit: true } : next(s, c)) })\n"
  )
  writeFileSync(
    join(pluginRoot, 'import-helper.ts'),
    "const { value } = await import('./helper')\nprocess.stdout.write(String(value))\n"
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

  expect(result.stdout).toContain('entry.ts: cannot import "installed"')
  expect(result.stderr).not.toContain('DEP0205')
  expect(result.status).toBe(0)
})

it('allows require() when another hook prepends a condition', () => {
  const result = runWithRegister(['--import', register, 'prepend-condition.ts'])

  expect(result.stderr).not.toContain('DEP0205')
  expect(result.status).toBe(0)
})

it('keeps resolving and loading when a test mocks path and fs builtins', () => {
  const result = runWithRegister(['--import', register, 'mock-builtins.ts'])

  expect(result.stdout).toBe('42')
  expect(result.stderr).not.toContain('DEP0205')
  expect(result.status).toBe(0)
})

it('lets a test register() loader intercept resolve and .ts/.tsx load', () => {
  const result = runWithRegister([
    '--trace-deprecation',
    '--import',
    register,
    'register-in-test.ts'
  ])

  expect(result.stdout).toBe('99:transformed:transformed-tsx:mock-pkg')
  expect(result.stderr).not.toContain('orca-test-register.mjs')
  expect(result.status).toBe(0)
})

it('lets a NODE_OPTIONS --require sync loader intercept relative imports', () => {
  const result = runWithRegister(['--import', register, 'import-helper.ts'], {
    NODE_OPTIONS: `--require=${join(pluginRoot, 'sync-loader.cjs')}`
  })

  expect(result.stdout).toBe('77')
  expect(result.stderr).not.toContain('DEP0205')
  expect(result.status).toBe(0)
})
