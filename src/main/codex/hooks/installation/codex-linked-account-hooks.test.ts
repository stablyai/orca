import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))
vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

type HookPass =
  | { mode: 'install'; hashes: Record<string, never> }
  | { mode: 'refresh' }
  | { mode: 'strip'; codexHashes: [] }

const { runCodexHookPassRequest } = await import('./codex-hook-pass-worker')

const USER_HOOKS = `{"_managed":{"owner":"my-plugin"},"description":"mine","hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo hi"}]}]}}`

let rootDir: string
let userHooksPath: string
let accountHome: string

beforeEach(() => {
  rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-linked-codex-hooks-')))
  homedirMock.mockReturnValue(join(rootDir, 'home'))
  vi.stubEnv('ORCA_USER_DATA_PATH', join(rootDir, 'user-data'))
  accountHome = join(rootDir, 'account')
  userHooksPath = join(rootDir, 'home', '.codex', 'hooks.json')
  mkdirSync(join(rootDir, 'home', '.codex'), { recursive: true })
  mkdirSync(accountHome)
  writeFileSync(userHooksPath, USER_HOOKS)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(rootDir, { recursive: true, force: true })
})

// Creating a file symlink on Windows needs a privilege test hosts may lack.
it
  .skipIf(process.platform === 'win32')
  .each<{ pass: HookPass }>([
    { pass: { mode: 'install', hashes: {} } },
    { pass: { mode: 'refresh' } },
    { pass: { mode: 'strip', codexHashes: [] } }
  ])(
  '$pass.mode leaves the user file an account hooks.json links to untouched',
  async ({ pass }) => {
    const accountHooksPath = join(accountHome, 'hooks.json')
    symlinkSync(userHooksPath, accountHooksPath)

    const result = await runCodexHookPassRequest({
      ...pass,
      runtimeHomePath: accountHome,
      configMirror: null,
      observation: null
    })

    expect(result.effects).toMatchObject({ kind: 'written' })
    expect(readFileSync(userHooksPath, 'utf-8')).toBe(USER_HOOKS)
    expect(lstatSync(accountHooksPath).isSymbolicLink()).toBe(false)
    expect(JSON.parse(readFileSync(accountHooksPath, 'utf-8'))).toEqual({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] }
    })
  }
)

it.runIf(process.platform === 'darwin')(
  'keeps the optional exit observer out of automatic approvals and preserves user positions',
  async () => {
    const managed = join(rootDir, 'codex-runtime-home', 'home')
    mkdirSync(managed, { recursive: true })
    vi.stubEnv('ORCA_CODEX_SESSION_END_OBSERVER', '1')
    const user = { hooks: [{ type: 'command', command: 'echo save' }] }
    const original = JSON.stringify({ hooks: { SessionEnd: [user] } })
    writeFileSync(userHooksPath, original)
    const install = async () => {
      await runCodexHookPassRequest({
        mode: 'install',
        runtimeHomePath: managed,
        hashes: {},
        configMirror: null,
        observation: null
      })
      return JSON.parse(readFileSync(join(managed, 'hooks.json'), 'utf8')).hooks.SessionEnd
    }
    const first = await install()
    expect(first).toHaveLength(2)
    expect(first[0]).toEqual(user)
    expect(await install()).toEqual(first)
    expect(readFileSync(userHooksPath, 'utf8')).toBe(original)
    const { readHookTrustEntries } = await import('../../trust/toml/config-toml-trust')
    expect(readHookTrustEntries(join(managed, 'config.toml')).size).toBe(0)
    vi.stubEnv('ORCA_CODEX_SESSION_END_OBSERVER', '0')
    expect(await install()).toEqual([user])
  }
)
