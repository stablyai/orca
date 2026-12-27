import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveLinuxBrowserRoot } from './linux-browser-root'

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-linux-browser-root-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('resolveLinuxBrowserRoot', () => {
  it('treats an empty XDG_CONFIG_HOME as unset', async () => {
    vi.stubEnv('XDG_CONFIG_HOME', '')
    const nativeRoot = join(home, '.config', 'google-chrome')
    mkdirSync(nativeRoot, { recursive: true })
    writeFileSync(join(nativeRoot, 'Local State'), '{}')

    await expect(resolveLinuxBrowserRoot({ linuxRoot: 'google-chrome' })).resolves.toBe(nativeRoot)
  })
})
