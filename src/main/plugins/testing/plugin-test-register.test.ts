import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'

const register = pathToFileURL(resolve('resources/plugins/declarative/orca-test-register.mjs')).href
const pluginRoot = realpathSync(mkdtempSync(join(tmpdir(), 'orca-plugin-register-')))

beforeAll(() => {
  const dependency = join(pluginRoot, 'node_modules', 'installed')
  mkdirSync(dependency, { recursive: true })
  writeFileSync(join(dependency, 'index.js'), '')
  writeFileSync(join(pluginRoot, 'legacy.cjs'), "require('path')")
  writeFileSync(join(pluginRoot, 'entry.ts'), "import './legacy.cjs'\nawait import('installed')")
})

afterAll(() => {
  rmSync(pluginRoot, { recursive: true, force: true })
})

it('refuses package imports but not require() under custom import and require conditions', () => {
  const result = spawnSync(
    process.execPath,
    ['--conditions=require', '--conditions=import', '--import', register, 'entry.ts'],
    {
      cwd: pluginRoot,
      env: { ...process.env, ORCA_PLUGIN_TEST_ROOT: pluginRoot },
      encoding: 'utf8'
    }
  )

  expect(result.stderr).toContain('entry.ts: cannot import "installed"')
  expect(result.status).toBe(1)
})
