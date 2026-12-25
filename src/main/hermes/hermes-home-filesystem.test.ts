import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const failure = vi.hoisted(() => ({ armed: false }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const writeFileSync: typeof actual.writeFileSync = (path, data, options) => {
    if (failure.armed) {
      actual.writeFileSync(path, 'partial', options)
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    actual.writeFileSync(path, data, options)
  }
  return { ...actual, writeFileSync }
})

import { writePluginFiles } from './hermes-home-filesystem'
import { HERMES_PLUGIN_MARKER } from './hermes-managed-plugin-source'

describe('Hermes status plugin files', () => {
  let dir: string
  let pluginDir: string
  const manifestPath = (): string => join(pluginDir, 'plugin.yaml')
  const initPath = (): string => join(pluginDir, '__init__.py')

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-hermes-plugin-'))
    pluginDir = join(dir, 'plugins', 'orca-status')
    mkdirSync(pluginDir, { recursive: true })
  })

  afterEach(() => {
    failure.armed = false
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps the installed plugin and no temp file when a write runs out of space', () => {
    const previousManifest = `# ${HERMES_PLUGIN_MARKER}\nname: orca-status\nversion: 0.0.0\n`
    const previousInit = `# ${HERMES_PLUGIN_MARKER}\nGENERATION = "old"\n`
    writeFileSync(manifestPath(), previousManifest)
    writeFileSync(initPath(), previousInit)

    failure.armed = true
    expect(() => writePluginFiles(pluginDir)).toThrow('no space left on device')
    failure.armed = false

    expect(readFileSync(manifestPath(), 'utf8')).toBe(previousManifest)
    expect(readFileSync(initPath(), 'utf8')).toBe(previousInit)
    expect(readdirSync(pluginDir).sort()).toEqual(['__init__.py', 'plugin.yaml'])
  })
})
