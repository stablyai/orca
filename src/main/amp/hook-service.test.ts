import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const realFs: { renameSync: typeof NodeFs.renameSync | null } = vi.hoisted(() => ({
  renameSync: null
}))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>()
  realFs.renameSync = fs.renameSync
  return { ...fs, renameSync: vi.fn(fs.renameSync) }
})

import { AmpHookService } from './hook-service'
import { AMP_PLUGIN_FILE, AMP_PLUGIN_MARKER } from './agent-status-plugin-source'

let dir: string
const platform = process.platform

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'amp-plugin-'))
  vi.stubEnv('HOME', dir)
  vi.stubEnv('USERPROFILE', dir)
})

afterEach(() => {
  vi.unstubAllEnvs()
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  vi.mocked(renameSync).mockImplementation(realFs.renameSync!)
  rmSync(dir, { recursive: true, force: true })
})

// Every other config writer retries the publish; one scanner lock on the plugin used to fail the Amp hook install.
it('installs the plugin through a transient Windows rename EPERM', () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  const pluginsDir = join(dir, '.config', 'amp', 'plugins')
  let refused = false
  vi.mocked(renameSync).mockImplementation((from, to) => {
    if (!refused) {
      refused = true
      throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
    }
    return realFs.renameSync!(from, to)
  })

  const status = new AmpHookService().install()

  expect(status.state).toBe('installed')
  expect(readFileSync(join(pluginsDir, AMP_PLUGIN_FILE), 'utf8')).toContain(AMP_PLUGIN_MARKER)
  expect(readdirSync(pluginsDir).filter((name) => name.endsWith('.tmp'))).toEqual([])
})
