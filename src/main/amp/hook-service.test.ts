import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const realFs: {
  rename: typeof fsPromises.rename | null
  renameSync: typeof NodeFs.renameSync | null
} = vi.hoisted(() => ({ rename: null, renameSync: null }))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>()
  realFs.renameSync = fs.renameSync
  return { ...fs, renameSync: vi.fn(fs.renameSync) }
})

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof fsPromises>()
  realFs.rename = fs.rename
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
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
})

afterEach(() => {
  vi.unstubAllEnvs()
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  vi.mocked(fsPromises.rename).mockImplementation(realFs.rename!)
  vi.mocked(renameSync).mockImplementation(realFs.renameSync!)
  rmSync(dir, { recursive: true, force: true })
})

function refuseFirstRename(onRefuse: () => void = () => {}): void {
  let refused = false
  const refuseOnce = (): void => {
    if (!refused) {
      refused = true
      onRefuse()
      throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
    }
  }
  vi.mocked(renameSync).mockImplementation((from, to) => {
    refuseOnce()
    realFs.renameSync!(from, to)
  })
  vi.mocked(fsPromises.rename).mockImplementation(async (from, to) => {
    refuseOnce()
    return realFs.rename!(from, to)
  })
}

// One scanner lock on the plugin used to fail the Amp hook install.
it('installs the plugin through a transient Windows rename EPERM', async () => {
  refuseFirstRename()

  const status = await new AmpHookService().install()

  expect(status.state).toBe('installed')
  expect(readFileSync(join(pluginsDir, AMP_PLUGIN_FILE), 'utf8')).toContain(AMP_PLUGIN_MARKER)
  expect(readdirSync(pluginsDir).filter((name) => name.endsWith('.tmp'))).toEqual([])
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
