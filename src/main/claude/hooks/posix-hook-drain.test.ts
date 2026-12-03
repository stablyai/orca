import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as providerExec from '../../provider-process/provider-exec-path'
import { installClaudeHookDrain, verifiedClaudeHookDrain } from './posix-hook-drain'

it.runIf(process.platform === 'linux')(
  'selects only the current bundle after a successful protocol reply',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-claude-hook-drain-'))
    const source = join(home, 'provider-exec')
    const env = { HOME: home, PATH: '/bin:/usr/bin' }
    vi.stubEnv('HOME', home)
    const bundle = vi.spyOn(providerExec, 'resolveProviderExecPath').mockReturnValue(source)
    const publish = () =>
      installClaudeHookDrain({
        agent: 'claude',
        state: 'installed',
        configPath: join(home, 'settings.json'),
        managedHooksPresent: true,
        detail: null
      })
    try {
      const supported = '#!/bin/sh\n[ "$1" = --drain-hook-stdin ] && cat >/dev/null && echo "{}"\n'
      await writeFile(source, supported)
      await publish()
      const selected = await verifiedClaudeHookDrain(env, home)
      assert(selected)
      await writeFile(source, '#!/bin/sh\nprintf "{}"\n')
      await publish()
      expect(await verifiedClaudeHookDrain(env, home)).toBeUndefined()
      await rm(source)
      expect(await verifiedClaudeHookDrain(env, home)).toBeUndefined()
      expect(await readFile(selected, 'utf8')).toBe(supported)
    } finally {
      bundle.mockRestore()
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  }
)
