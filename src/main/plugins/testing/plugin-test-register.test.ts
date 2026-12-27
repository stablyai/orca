import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'

const register = pathToFileURL(resolve('resources/plugins/declarative/orca-test-register.mjs')).href
const pluginRoot = realpathSync(mkdtempSync(join(tmpdir(), 'orca-plugin-register-')))
const outsideRoot = realpathSync(mkdtempSync(join(tmpdir(), 'orca-plugin-outside-')))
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
      "try { await import('installed') } catch (error) { process.stdout.write(String(error) + '\\n') }",
      "try { await import('./%zz') } catch (error) { process.stdout.write(String(error)) }"
    ].join('\n')
  )
  writeFileSync(join(pluginRoot, 'helper.ts'), 'export const value: number = 42\n')
  writeFileSync(join(pluginRoot, 'uses-helper.ts'), "export { value } from './helper'\n")
  writeFileSync(join(pluginRoot, 'plain.js'), "export const label = 'real-js'\n")
  writeFileSync(join(pluginRoot, 'plain.mjs'), "export const label = 'real-mjs'\n")
  writeFileSync(
    join(pluginRoot, 'ts-imports-js.ts'),
    "import { label } from './plain.js'\nexport const combined: string = `ts:${label}`\n"
  )
  writeFileSync(join(pluginRoot, 'target.ts'), "export const label: string = 'original'\n")
  writeFileSync(join(pluginRoot, 'view.tsx'), "export const view = () => 'orig-tsx'\n")
  writeFileSync(join(pluginRoot, 'blocked-resolve.ts'), "export const v = 'real'\n")
  writeFileSync(join(pluginRoot, 'blocked-load.ts'), "export const v = 'real'\n")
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
    join(pluginRoot, 'prepend-require-condition.ts'),
    [
      "import { registerHooks } from 'node:module'",
      "registerHooks({ resolve: (s, c, next) => next(s, { ...c, conditions: ['require', ...c.conditions] }) })",
      "try { await import('installed') } catch (error) { process.stdout.write(String(error)) }"
    ].join('\n')
  )
  writeFileSync(join(pluginRoot, 'ambiguous'), "export const picked = 'bare-file'\n")
  writeFileSync(join(pluginRoot, 'ambiguous.ts'), "export const picked: string = 'ts-file'\n")
  mkdirSync(join(pluginRoot, 'sub'), { recursive: true })
  writeFileSync(join(pluginRoot, 'sub', 'helper.ts'), "export const encoded: string = 'sub-ok'\n")
  const outsideFile = join(outsideRoot, 'root-file.ts')
  writeFileSync(outsideFile, "export const origin = 'outside-disk'\n")
  const rootRelative = outsideFile.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/')
  const pluginRootMatch = join(pluginRoot, ...rootRelative.split('/').filter(Boolean))
  mkdirSync(resolve(pluginRootMatch, '..'), { recursive: true })
  writeFileSync(pluginRootMatch, "export const origin: string = 'inside-plugin'\n")
  writeFileSync(
    join(pluginRoot, 'prefer-orca-resolution.ts'),
    [
      `import { origin } from ${JSON.stringify(rootRelative)}`,
      "import { picked } from './ambiguous'",
      "import { encoded } from './sub%2Fhelper.ts'",
      'process.stdout.write(`${origin}:${picked}:${encoded}`)'
    ].join('\n')
  )
  writeFileSync(
    join(pluginRoot, 'mock-builtins.ts'),
    [
      "import fs from 'node:fs'",
      "import path from 'node:path'",
      "import workerThreads from 'node:worker_threads'",
      "import { syncBuiltinESMExports } from 'node:module'",
      "import { mock } from 'node:test'",
      "mock.method(path, 'join', () => '/fake')",
      "mock.method(path, 'resolve', () => '/fake/resolved')",
      "mock.method(path, 'normalize', () => '/fake/normalized')",
      "mock.method(fs, 'existsSync', () => false)",
      "mock.method(fs, 'realpathSync', () => { throw new Error('mock-realpath') })",
      "mock.method(fs, 'readFileSync', () => 'export const value = 0; export const label = \"mocked\"')",
      "mock.method(workerThreads, 'receiveMessageOnPort', () => undefined)",
      'syncBuiltinESMExports()',
      'const origFind = Array.prototype.find',
      'Array.prototype.find = () => undefined',
      'try {',
      "  const { value } = await import('./uses-helper.ts')",
      "  const plainJs = (await import('./plain.js')).label",
      "  const plainMjs = (await import('./plain.mjs')).label",
      "  const tsJs = (await import('./ts-imports-js.ts')).combined",
      '  process.stdout.write(`${value}:${plainJs}:${plainMjs}:${tsJs}`)',
      '} finally {',
      '  Array.prototype.find = origFind',
      '}'
    ].join('\n')
  )
  writeFileSync(
    join(pluginRoot, 'async-loader.mjs'),
    [
      'export async function resolve(s, c, next) {',
      "  if (s === './blocked-resolve') throw new Error('resolve-blocked')",
      "  if (s === 'orca') return { url: 'data:text/javascript,export const marker = \"custom-orca\"', shortCircuit: true }",
      "  if (s === './helper') return { url: 'data:text/javascript,export const value = 99', shortCircuit: true }",
      "  if (s === 'virtual-pkg') return { url: 'data:text/javascript,export default \"mock-pkg\"', shortCircuit: true }",
      '  return next(s, c)',
      '}',
      'export async function load(u, c, next) {',
      "  if (u.endsWith('blocked-load.ts')) throw new Error('load-blocked')",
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
      "const orcaMarker = ((await import('orca')) as { marker: string }).marker",
      "const { value } = await import('./helper')",
      "const { label } = await import('./target.ts')",
      "const { view } = await import('./view.tsx')",
      "const pkg = (await import('./pkg-source.ts')).default",
      "let resolveErr = ''",
      "try { await import('./blocked-resolve') } catch (e) { resolveErr = (e as Error).message }",
      "let loadErr = ''",
      "try { await import('./blocked-load.ts') } catch (e) { loadErr = (e as Error).message }",
      'process.stdout.write(`${orcaMarker}:${value}:${label}:${view()}:${pkg}:${resolveErr}:${loadErr}`)'
    ].join('\n')
  )
  const spacedDir = join(pluginRoot, 'with space')
  mkdirSync(spacedDir, { recursive: true })
  writeFileSync(
    join(spacedDir, 'sync-loader.cjs'),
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
  rmSync(outsideRoot, { recursive: true, force: true })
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
  expect(result.stdout).toContain('entry.ts: cannot import "./%zz": malformed escape')
  expect(result.stderr).not.toContain('DEP0205')
  expect(result.status).toBe(0)
})

it('allows require() when another hook prepends a condition and still refuses ESM package imports with prepended require', () => {
  const cjsResult = runWithRegister(['--import', register, 'prepend-condition.ts'])

  expect(cjsResult.stderr).not.toContain('DEP0205')
  expect(cjsResult.status).toBe(0)

  const esmResult = runWithRegister(['--import', register, 'prepend-require-condition.ts'])

  expect(esmResult.stdout).toContain('prepend-require-condition.ts: cannot import "installed"')
  expect(esmResult.stderr).not.toContain('DEP0205')
  expect(esmResult.status).toBe(0)
})

it('prefers plugin-root and extensioned resolution over Node defaultResolve matches', () => {
  const result = runWithRegister(['--import', register, 'prefer-orca-resolution.ts'])

  expect(result.stdout).toBe('inside-plugin:ts-file:sub-ok')
  expect(result.stderr).not.toContain('DEP0205')
  expect(result.status).toBe(0)
})

it('keeps resolving and loading .ts, .js, and .mjs when a test mocks path and fs builtins', () => {
  const result = runWithRegister(['--throw-deprecation', '--import', register, 'mock-builtins.ts'])

  expect(result.stdout).toBe('42:real-js:real-mjs:ts:real-js')
  expect(result.stderr).not.toContain('DEP0205')
  expect(result.status).toBe(0)
})

it('lets a test register() loader replace orca and intercept or reject resolve and .ts/.tsx load', () => {
  const result = runWithRegister(['--import', register, 'register-in-test.ts'])

  expect(result.stdout).toBe(
    'custom-orca:99:transformed:transformed-tsx:mock-pkg:resolve-blocked:load-blocked'
  )
  expect(result.status).toBe(0)
})

it('lets a NODE_OPTIONS --require sync loader intercept relative imports', () => {
  const result = runWithRegister(['--import', register, 'import-helper.ts'], {
    NODE_OPTIONS: `--require="${join(pluginRoot, 'with space', 'sync-loader.cjs')}"`
  })

  expect(result.stdout).toBe('77')
  expect(result.stderr).not.toContain('DEP0205')
  expect(result.status).toBe(0)
})

it('works with --input-type=module --eval (as used by plugin check)', () => {
  const result = runWithRegister([
    '--throw-deprecation',
    '--import',
    register,
    '--input-type=module',
    '--eval',
    "const { value } = await import('./helper.ts'); process.stdout.write(String(value))"
  ])

  expect(result.stdout).toBe('42')
  expect(result.stderr).not.toContain('DEP0205')
  expect(result.status).toBe(0)
})
