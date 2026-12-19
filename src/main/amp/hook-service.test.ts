import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return { ...fs, rename: vi.fn(fs.rename) }
})

import { AmpHookService } from './hook-service'
import { AMP_PLUGIN_FILE, AMP_PLUGIN_MARKER } from './agent-status-plugin-source'

let dir: string
let pluginsDir: string
const platform = process.platform

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'amp-plugin-'))
  pluginsDir = join(dir, '.config', 'amp', 'plugins')
  vi.stubEnv('HOME', dir)
  vi.stubEnv('USERPROFILE', dir)
  vi.stubEnv('XDG_CONFIG_HOME', '')
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
})

afterEach(() => {
  vi.unstubAllEnvs()
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  vi.mocked(rename).mockReset()
  rmSync(dir, { recursive: true, force: true })
})

function refuseFirstRename(onRefuse: () => void = () => {}): void {
  vi.mocked(rename).mockImplementationOnce(async () => {
    onRefuse()
    throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
  })
}

it('installs the plugin through a transient Windows rename EPERM', async () => {
  refuseFirstRename()

  const status = await new AmpHookService().install()

  expect(status.state).toBe('installed')
  expect(vi.mocked(rename)).toHaveBeenCalledTimes(2)
  expect(readFileSync(join(pluginsDir, AMP_PLUGIN_FILE), 'utf8')).toContain(AMP_PLUGIN_MARKER)
  expect(readdirSync(pluginsDir).filter((name) => name.endsWith('.tmp'))).toEqual([])
})

it('installs the plugin under an absolute XDG_CONFIG_HOME like the Amp CLI', async () => {
  const xdgPluginsDir = join(dir, 'xdg', 'amp', 'plugins')
  vi.stubEnv('XDG_CONFIG_HOME', join(dir, 'xdg'))

  expect((await new AmpHookService().install()).state).toBe('installed')
  expect(readFileSync(join(xdgPluginsDir, AMP_PLUGIN_FILE), 'utf8')).toContain(AMP_PLUGIN_MARKER)

  vi.stubEnv('XDG_CONFIG_HOME', 'relative-xdg')
  expect(new AmpHookService().getStatus().configPath).toBe(join(pluginsDir, AMP_PLUGIN_FILE))
})

it('does not publish the plugin when hooks are disabled during the retry', async () => {
  let enabled = true
  refuseFirstRename(() => {
    enabled = false
  })

  await new AmpHookService().install({ shouldContinue: () => enabled })

  expect(existsSync(join(pluginsDir, AMP_PLUGIN_FILE))).toBe(false)
  expect(readdirSync(pluginsDir)).toEqual([])
})

it('does not overwrite an unmanaged plugin created before rename completes', async () => {
  const pluginPath = join(pluginsDir, AMP_PLUGIN_FILE)
  const customContent = '// user custom plugin\nexport default {}\n'
  refuseFirstRename(() => {
    writeFileSync(pluginPath, customContent, 'utf8')
  })

  const status = await new AmpHookService().install()

  expect(status.state).toBe('partial')
  expect(status.managedHooksPresent).toBe(false)
  expect(readFileSync(pluginPath, 'utf8')).toBe(customContent)
  expect(readdirSync(pluginsDir).filter((name) => name.endsWith('.tmp'))).toEqual([])
})
