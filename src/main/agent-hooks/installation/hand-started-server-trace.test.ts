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

it('never looks in a server a desktop deployed or `orca serve` started, or on a build that does not ask', async () => {
  const managed = { ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: '/home/u/.orca-remote/activation' }
  expect(await traceAfterEntry(() => {}, managed)).toBe('unknown')
  expect(await traceAfterEntry(() => {}, { ORCA_SERVE_DESKTOP_PROFILE: '1' })).toBe('unknown')
  expect(await traceAfterEntry(() => {}, {}, false)).toBe('unknown')
})

it.skipIf(process.platform === 'win32')(
  'has `orca serve` look before it unpacks the server, and the server take that answer',
  async () => {
    const { markServeFreshHost } =
      await import('../../../cli/runtime/serve/startup/serve-fresh-host-mark')
    const mark = async (
      prepare: (home: string, data: string) => void,
      env: NodeJS.ProcessEnv = {},
      active = true
    ): Promise<NodeJS.ProcessEnv> => {
      const home = mkdtempSync(join(tmpdir(), 'orca-server-trace-'))
      homes.push(home)
      const data = join(home, 'config', 'orca')
      prepare(home, data)
      await markServeFreshHost(data, env, active, home)
      return env
    }
    const clean = await mark(() => {})
    expect(clean.ORCA_AGENT_HOOK_FRESH_HOST).toBe('1')
    const saved = await mark((_home, data) => {
      mkdirSync(data, { recursive: true })
      writeFileSync(join(data, 'orca-profile-index.json'), '{}')
    })
    expect(saved.ORCA_AGENT_HOOK_FRESH_HOST).toBe('')
    // A serve that re-runs itself after unpacking keeps its first answer.
    expect(
      (await mark(() => {}, { ORCA_AGENT_HOOK_FRESH_HOST: '' })).ORCA_AGENT_HOOK_FRESH_HOST
    ).toBe('')
    expect((await mark(() => {}, {}, false)).ORCA_AGENT_HOOK_FRESH_HOST).toBeUndefined()

    const trace = await import('./orca-root-trace')
    const served = { ORCA_SERVE_DESKTOP_PROFILE: '1' }
    expect(trace.isFreshHostServerLaunch({ ...served, ...clean }, true)).toBe(true)
    expect(trace.isFreshHostServerLaunch({ ...served, ...saved }, true)).toBe(false)
    expect(trace.isFreshHostServerLaunch({ ...served, ...clean }, false)).toBe(false)
  }
)
