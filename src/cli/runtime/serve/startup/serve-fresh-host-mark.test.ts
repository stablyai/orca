import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { markServeFreshHost } from './serve-fresh-host-mark'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

async function mark(
  prepare: (home: string, data: string) => void,
  env: NodeJS.ProcessEnv = {},
  active = true,
  platform: NodeJS.Platform = process.platform
): Promise<string | undefined> {
  const home = mkdtempSync(join(tmpdir(), 'orca-serve-mark-'))
  homes.push(home)
  const data = join(home, 'config', 'orca')
  prepare(home, data)
  await markServeFreshHost(() => data, env, active, home, platform)
  return env.ORCA_AGENT_HOOK_FRESH_HOST
}

it.skipIf(process.platform === 'win32')(
  'tells the server it is new only when nothing of Orca was there before serve wrote anything',
  async () => {
    expect(await mark(() => {})).toBe('1')
    expect(
      await mark((_home, data) => {
        mkdirSync(data, { recursive: true })
        writeFileSync(join(data, 'orca-profile-index.json'), '{}')
      })
    ).toBe('')
    expect(
      await mark((home) => {
        mkdirSync(join(home, '.orca', 'agent-hooks'), { recursive: true })
        writeFileSync(join(home, '.orca', 'agent-hooks', 'claude-hook.sh'), '')
      })
    ).toBe('')
    // An Orca server used this account, in a folder this serve does not use.
    expect(
      await mark((home) => {
        mkdirSync(join(home, '.local', 'share', 'Orca', 'logs'), { recursive: true })
      })
    ).toBe('')
    // A value handed in from outside is never believed.
    expect(
      await mark(
        (home) => {
          mkdirSync(join(home, '.orca', 'agent-hooks'), { recursive: true })
        },
        { ORCA_AGENT_HOOK_FRESH_HOST: '1' }
      )
    ).toBe('')
  }
)

it('sets nothing on a build that does not ask, and never says new on Windows', async () => {
  expect(await mark(() => {}, {}, false)).toBeUndefined()
  expect(await mark(() => {}, { ORCA_AGENT_HOOK_FRESH_HOST: '1' }, true, 'win32')).toBe('')
})
