import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readGuestWindowsDriveMountsAsync } from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { installedOpenCode2Command } from './installed-opencode2-command'

vi.mock(import('../wsl/filesystem/wsl-guest-windows-drive-path'), async (importOriginal) => ({
  ...(await importOriginal()),
  readGuestWindowsDriveMountsAsync: vi.fn()
}))

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-opencode2-'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it.skipIf(process.platform === 'win32')(
  'does not resume a WSL host session with the OpenCode installed in Windows',
  async () => {
    const npm = join(root, 'c', 'npm')
    await mkdir(npm, { recursive: true })
    await writeFile(join(npm, 'opencode'), '#!/bin/sh\necho 2.0.0\n', { mode: 0o755 })
    vi.stubEnv('PATH', `/usr/bin:/bin:${npm}`)
    vi.mocked(readGuestWindowsDriveMountsAsync).mockResolvedValue([join(root, 'c')])

    expect(await installedOpenCode2Command(null)).toBeUndefined()
  }
)
