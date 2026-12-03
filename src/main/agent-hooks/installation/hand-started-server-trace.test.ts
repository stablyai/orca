import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const homes: string[] = []

beforeEach(() => {
  vi.resetModules()
})

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

/** What the server's new-profile check sees after its entry, for a home prepared by `prepare`. */
async function traceAfterEntry(
  prepare: (home: string, data: string) => void,
  env: NodeJS.ProcessEnv = {},
  active = true
): Promise<string> {
  const home = mkdtempSync(join(tmpdir(), 'orca-server-trace-'))
  homes.push(home)
  const data = join(home, 'data', 'Orca')
  prepare(home, data)
  const trace = await import('./orca-root-trace')
  trace.captureHandStartedServerTraceAtEntry(data, env, active, home)
  return trace.orcaRootTraceAtEntry(env)
}

it.skipIf(process.platform === 'win32')(
  'lets a server someone started themselves decide from its own folders',
  async () => {
    expect(await traceAfterEntry(() => {})).toBe('absent')
    expect(
      await traceAfterEntry((_home, data) => {
        mkdirSync(data, { recursive: true })
        writeFileSync(join(data, 'orca-data.json'), '{}')
      })
    ).toBe('present')
    expect(
      await traceAfterEntry((home) => {
        mkdirSync(join(home, '.orca', 'agent-hooks'), { recursive: true })
      })
    ).toBe('present')
  }
)

it('never looks in a server a desktop deployed, or on a build that does not ask', async () => {
  const managed = { ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: '/home/u/.orca-remote/activation' }
  expect(await traceAfterEntry(() => {}, managed)).toBe('unknown')
  expect(await traceAfterEntry(() => {}, {}, false)).toBe('unknown')
})
