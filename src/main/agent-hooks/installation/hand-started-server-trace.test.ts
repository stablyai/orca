import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as OpenDirectory from '../../../shared/open-directory'

const openedFolders = vi.hoisted((): string[] => [])
vi.mock('../../../shared/open-directory', async (importOriginal) => {
  const real = await importOriginal<typeof OpenDirectory>()
  return {
    ...real,
    openDirectorySync: (path: string) => {
      openedFolders.push(path)
      return real.openDirectorySync(path)
    }
  }
})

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
  active = true,
  platform: NodeJS.Platform = process.platform
): Promise<string> {
  const home = mkdtempSync(join(tmpdir(), 'orca-server-trace-'))
  homes.push(home)
  const data = join(home, 'data', 'Orca')
  prepare(home, data)
  const trace = await import('./orca-root-trace')
  trace.captureHandStartedServerTraceAtEntry(data, env, active, home, platform)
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
    // An Orca desktop app or another server used this account, in a folder this server does not use.
    expect(
      await traceAfterEntry((home) => {
        mkdirSync(join(home, '.config', 'orca', 'logs'), { recursive: true })
      })
    ).toBe('present')
    const elsewhere = mkdtempSync(join(tmpdir(), 'orca-server-xdg-'))
    homes.push(elsewhere)
    mkdirSync(join(elsewhere, 'Orca', 'logs'), { recursive: true })
    expect(await traceAfterEntry(() => {}, { XDG_DATA_HOME: elsewhere })).toBe('present')
  }
)

it.skipIf(process.platform === 'win32')(
  'opens no folder for a server that already has a saved profile',
  async () => {
    openedFolders.length = 0
    expect(await traceAfterEntry(() => {})).toBe('absent')
    expect(openedFolders.length).toBeGreaterThan(0)
    openedFolders.length = 0
    expect(
      await traceAfterEntry((_home, data) => {
        mkdirSync(data, { recursive: true })
        writeFileSync(join(data, 'orca-profile-index.json'), '{}')
      })
    ).toBe('present')
    expect(openedFolders).toEqual([])
  }
)

it('never looks in a server a desktop deployed or `orca serve` started, on Windows, or on a build that does not ask', async () => {
  const managed = { ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: '/home/u/.orca-remote/activation' }
  expect(await traceAfterEntry(() => {}, managed)).toBe('unknown')
  expect(await traceAfterEntry(() => {}, { ORCA_SERVE_DESKTOP_PROFILE: '1' })).toBe('unknown')
  expect(await traceAfterEntry(() => {}, {}, false)).toBe('unknown')
  expect(await traceAfterEntry(() => {}, {}, true, 'win32')).toBe('unknown')
})

it('takes the answer `orca serve` found before it unpacked the server', async () => {
  const trace = await import('./orca-root-trace')
  const served = { ORCA_SERVE_DESKTOP_PROFILE: '1' }
  expect(trace.isFreshHostServerLaunch({ ...served, ORCA_AGENT_HOOK_FRESH_HOST: '1' }, true)).toBe(
    true
  )
  expect(trace.isFreshHostServerLaunch({ ...served, ORCA_AGENT_HOOK_FRESH_HOST: '' }, true)).toBe(
    false
  )
  expect(trace.isFreshHostServerLaunch({ ...served, ORCA_AGENT_HOOK_FRESH_HOST: '1' }, false)).toBe(
    false
  )
})
