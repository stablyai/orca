import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { resolveOpenCodeOnLoginPath } from './opencode-model-executable'

it.skipIf(process.platform === 'win32')(
  'finds a CLI added to the shell profile after a cached miss',
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'orca-opencode-path-'))
    const shell = join(cwd, 'shell')
    const bin = join(cwd, 'bin')
    const profile = join(cwd, 'profile')
    const executable = 'orca-opencode-test-cli'
    const env = { PATH: '/usr/bin:/bin' }
    try {
      await mkdir(bin)
      await writeFile(join(bin, executable), '#!/bin/sh\n', { mode: 0o755 })
      await writeFile(shell, '#!/bin/sh\n. "${0%/*}/profile"\nexec /bin/sh -c "$2"\n', {
        mode: 0o755
      })
      await writeFile(profile, 'export PATH=/usr/bin:/bin\n')
      vi.stubEnv('SHELL', shell)
      await expect(resolveOpenCodeOnLoginPath(executable, { cwd, env })).resolves.toBeNull()
      await writeFile(profile, 'export PATH="${0%/*}/bin:$PATH"\n')
      await expect(resolveOpenCodeOnLoginPath(executable, { cwd, env })).resolves.toBe(
        join(bin, executable)
      )
      expect(env.PATH.split(':')[0]).toBe(bin)
    } finally {
      vi.unstubAllEnvs()
      await rm(cwd, { recursive: true, force: true })
    }
  }
)
