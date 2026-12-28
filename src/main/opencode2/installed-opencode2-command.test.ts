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
  'resumes a WSL host session only with an OpenCode installed in the distro',
  async () => {
    const npm = join(root, 'c', 'npm')
    const distro = join(root, "it's local")
    for (const dir of [npm, distro]) {
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'opencode'), '#!/bin/sh\necho 2.0.0\n', { mode: 0o755 })
    }
    vi.mocked(readGuestWindowsDriveMountsAsync).mockResolvedValue([join(root, 'c')])

    // No system folders: this computer may have its own OpenCode there.
    vi.stubEnv('PATH', npm)
    expect(await installedOpenCode2Command(null)).toBeUndefined()

    vi.stubEnv('PATH', `${npm}:${distro}`)
    expect(await installedOpenCode2Command(null)).toBe(
      `'${root}/it'\\''s local/opencode' --standalone`
    )
  }
)
