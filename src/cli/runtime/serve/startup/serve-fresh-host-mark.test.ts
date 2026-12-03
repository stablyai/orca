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
  active = true
): Promise<string | undefined> {
  const home = mkdtempSync(join(tmpdir(), 'orca-serve-mark-'))
  homes.push(home)
  const data = join(home, 'config', 'orca')
  prepare(home, data)
  await markServeFreshHost(data, env, active, home)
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
    // A serve that re-runs itself after unpacking keeps its first answer.
    expect(await mark(() => {}, { ORCA_AGENT_HOOK_FRESH_HOST: '' })).toBe('')
  }
)

it('sets nothing on a build that does not ask', async () => {
  expect(await mark(() => {}, {}, false)).toBeUndefined()
})
