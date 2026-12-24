import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))
vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

const { writeCodexRuntimeUserHookRefreshEffects } =
  await import('../../hooks/installation/codex-hook-refresh-effects')
const { writeCodexHookInstallEffects } =
  await import('../../hooks/installation/codex-hook-install-effects')
const { readHooksJson } =
  await import('../../../agent-hooks/installation/configuration/hooks-json-read')
const { mutateRealHomeHooksPreservingUserTrust } = await import('./codex-user-hook-trust-moves')
const { readHookTrustEntries, upsertHookTrustEntries } = await import('../toml/config-toml-trust')

// Stands for the hash Codex recorded: Orca can't compute one, so any other value was invented.
const RECORDED = 'sha256:recorded-by-codex'
const COMMAND = { type: 'command', command: 'echo hi' }
const MCP = { type: 'mcp_tool', server: 'demo', tool: 'log', input: { level: 'info' }, timeout: 5 }

let rootDir: string
const systemHome = (): string => join(rootDir, 'home', '.codex')
const runtimeHome = (): string => join(rootDir, 'runtime')

function writeHooks(home: string, groups: object[]): void {
  writeFileSync(join(home, 'hooks.json'), JSON.stringify({ hooks: { PostToolUse: groups } }))
}

function approve(home: string, groupIndex: number, enabled = true): void {
  upsertHookTrustEntries(join(home, 'config.toml'), [
    {
      sourcePath: join(home, 'hooks.json'),
      eventLabel: 'post_tool_use',
      groupIndex,
      handlerIndex: 0,
      trustedHash: RECORDED,
      enabled
    }
  ])
}

const trust = (home: string) =>
  [...readHookTrustEntries(join(home, 'config.toml'))].map(([key, state]) => ({
    at: key.slice(key.indexOf(':post_tool_use:') + ':post_tool_use:'.length),
    ...state
  }))

beforeEach(() => {
  rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-mcp-hook-trust-')))
  homedirMock.mockReturnValue(join(rootDir, 'home'))
  mkdirSync(systemHome(), { recursive: true })
  mkdirSync(runtimeHome(), { recursive: true })
  writeFileSync(join(systemHome(), 'config.toml'), 'model = "m"\n')
  writeHooks(systemHome(), [{ hooks: [COMMAND] }, { matcher: 'Bash', hooks: [MCP] }])
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
})

describe.each([
  { pass: 'refresh', runPass: writeCodexRuntimeUserHookRefreshEffects },
  { pass: 'install', runPass: (home: string) => writeCodexHookInstallEffects(home, {}) }
])('mcp_tool hook trust in a managed home, $pass pass', ({ runPass }) => {
  it.each([true, false])('mirrors the recorded hash with enabled=%s and its revocation', (on) => {
    approve(systemHome(), 1, on)
    runPass(runtimeHome())
    runPass(runtimeHome())
    expect(trust(runtimeHome())).toEqual([{ at: '1:0', trustedHash: RECORDED, enabled: on }])

    writeFileSync(join(systemHome(), 'config.toml'), 'model = "m"\n')
    runPass(runtimeHome())
    expect(trust(runtimeHome())).toEqual([])
    expect(trust(systemHome())).toEqual([])
  })

  it('keeps an approval given in the managed home', () => {
    runPass(runtimeHome())
    expect(trust(runtimeHome())).toEqual([])

    approve(runtimeHome(), 1)
    runPass(runtimeHome())
    const kept = [{ at: '1:0', trustedHash: RECORDED, enabled: true }]
    expect(trust(systemHome())).toEqual(kept)
    expect(trust(runtimeHome())).toEqual(kept)
  })

  it.each([
    ['server', { hooks: [{ ...MCP, server: 'other' }] }],
    ['tool', { hooks: [{ ...MCP, tool: 'other' }] }],
    ['input', { hooks: [{ ...MCP, input: { level: 'debug' } }] }],
    ['timeout', { hooks: [{ ...MCP, timeout: 6 }] }],
    ['unknown field', { hooks: [{ ...MCP, onFailure: 'block' }] }],
    ['matcher', { matcher: 'Read', hooks: [MCP] }]
  ])('gives no trust to a hook with another %s', (_field, edited) => {
    runPass(runtimeHome())
    approve(runtimeHome(), 1)
    writeHooks(systemHome(), [{ hooks: [COMMAND] }, { matcher: 'Bash', ...edited }])

    runPass(runtimeHome())

    expect(trust(systemHome())).toEqual([])
    expect(trust(runtimeHome())).toEqual([])
  })

  it('never writes a new hash for a hook edited after its approval', () => {
    approve(systemHome(), 1)
    writeHooks(systemHome(), [{ hooks: [COMMAND] }, { hooks: [{ ...MCP, server: 'other' }] }])

    runPass(runtimeHome())

    // Codex compares this hash with the hook's content and asks again.
    expect(trust(runtimeHome())).toEqual([{ at: '1:0', trustedHash: RECORDED, enabled: true }])
  })
})

it("moves an mcp_tool approval when Orca's edit shifts the hook in ~/.codex", () => {
  approve(systemHome(), 1)
  const beforeHooks = readHooksJson(join(systemHome(), 'hooks.json'))?.hooks ?? {}
  const afterHooks = { PostToolUse: beforeHooks.PostToolUse.slice(1) }

  mutateRealHomeHooksPreservingUserTrust({
    sourcePaths: [join(systemHome(), 'hooks.json')],
    tomlPath: join(systemHome(), 'config.toml'),
    beforeHooks,
    afterHooks,
    writeHooks: () => writeHooks(systemHome(), afterHooks.PostToolUse)
  })

  expect(trust(systemHome())).toEqual([{ at: '0:0', trustedHash: RECORDED, enabled: true }])
})
