// The access prompt and the page name whom a push goes out as by this.
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { hasGitLogin } from './bot-local-sign-ins'

it.skipIf(process.platform === 'win32')(
  "counts an SSH key as the person's login only where GitHub is known and the key is there",
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'git-login-'))
    const program = async (name: string, body: string) => {
      await writeFile(join(home, name), `#!/bin/sh\n${body}\n`)
      await chmod(join(home, name), 0o755)
    }
    await writeFile(join(home, 'made-up key'), '')
    vi.stubEnv('HOME', home)
    vi.stubEnv('PATH', home)
    vi.useFakeTimers({ toFake: ['Date'] })
    const has = async (isKnown: boolean, settings: string) => {
      await program('ssh-keygen', `exit ${isKnown ? 0 : 1}`)
      await program('ssh', `echo '${settings}'`)
      // No helper has a login.
      await program('git', 'exit 128')
      vi.advanceTimersByTime(60_000)
      return hasGitLogin()
    }
    try {
      expect(await has(true, 'identityfile ~/.ssh/id_rsa\nidentityfile ~/made-up key')).toBe(true)
      expect(await has(true, 'identityfile %d/made-up key')).toBe(true)
      expect(await has(true, 'identityagent /agent.sock\nidentityfile ~/.ssh/id_rsa')).toBe(true)
      expect(await has(true, 'identityagent none\nidentityfile ~/.ssh/id_rsa')).toBe(false)
      expect(await has(false, 'identityfile ~/made-up key')).toBe(false)
    } finally {
      vi.useRealTimers()
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  }
)
