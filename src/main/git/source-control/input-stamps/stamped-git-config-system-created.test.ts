import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readStampedGitConfig } from './stamped-git-config'

it('notices a system config created while GIT_CONFIG_NOSYSTEM is false', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-system-config-'))
  try {
    const repo = join(root, 'repo')
    const system = join(root, 'system.gitconfig')
    const global = join(root, 'global.gitconfig')
    await writeFile(global, '')
    vi.stubEnv('GIT_CONFIG_GLOBAL', global)
    vi.stubEnv('GIT_CONFIG_SYSTEM', system)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '0')
    execFileSync('git', ['init', '--quiet', repo])
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(vi.getRealSystemTime() + 5_000)
    expect(
      (await readStampedGitConfig(repo, {}))?.values.get('status.showuntrackedfiles')
    ).toBeUndefined()

    await writeFile(system, '[status]\nshowUntrackedFiles = no\n')

    expect((await readStampedGitConfig(repo, {}))?.values.get('status.showuntrackedfiles')).toBe(
      'no'
    )
  } finally {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
