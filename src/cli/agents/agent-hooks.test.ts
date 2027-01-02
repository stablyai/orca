import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_HOOK_HANDLERS } from './agent-hooks.js'

const mockedHome = vi.hoisted(() => ({ current: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => mockedHome.current || actual.homedir() }
})

function makeFakeClient(call: (method: string, params?: unknown) => Promise<unknown>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent hooks off only reads isRemote, getOfflineRuntimeAdmission, and call.
  return {
    isRemote: false,
    getOfflineRuntimeAdmission: async () => ({ reachable: true, legacyPidRunning: false }),
    call
  } as never
}

function seedLegacyDshInstall(home: string, legacyConfigPath: string): void {
  const hooksDir = join(home, '.orca', 'agent-hooks')
  const managedHooksPath = join(hooksDir, 'dsh-hooks.json')
  const scriptFile = process.platform === 'win32' ? 'dsh-hook.cmd' : 'dsh-hook.sh'
  const command = `"${join(hooksDir, scriptFile)}"`
  const events = [
    'SessionStart',
    'UserPromptSubmit',
    'PreToolUse',
    'PostToolUse',
    'Stop',
    'SubagentStart',
    'SubagentStop'
  ]
  const hooks = Object.fromEntries(
    events.map((event) => [event, [{ hooks: [{ type: 'command', command }] }]])
  )
  mkdirSync(hooksDir, { recursive: true })
  writeFileSync(managedHooksPath, `${JSON.stringify({ hooks }, null, 2)}\n`)
  mkdirSync(join(legacyConfigPath, '..'), { recursive: true })
  writeFileSync(
    legacyConfigPath,
    [
      '# >>> orca-managed-dsh-hooks (managed by Orca; do not edit) >>>',
      '- insert:',
      '    - id: orca-agent-hooks',
      "      name: '@deepseek-ai/dsh-hooks-claude-code'",
      '      config:',
      `        configPath: '${managedHooksPath.replaceAll("'", "''")}'`,
      '# <<< orca-managed-dsh-hooks <<<',
      ''
    ].join('\n')
  )
}

describe('orca agent hooks off against a running runtime', () => {
  let root: string
  let home: string
  let workDir: string
  let userDataDir: string
  let originalCwd: string

  beforeEach(() => {
    originalCwd = process.cwd()
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cli-agent-hooks-')))
    home = join(root, 'home')
    workDir = join(root, 'work')
    userDataDir = join(root, 'user-data')
    mkdirSync(home, { recursive: true })
    mkdirSync(workDir, { recursive: true })
    mkdirSync(userDataDir, { recursive: true })
    mockedHome.current = home
    process.chdir(workDir)
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
    vi.stubEnv('APPDATA', join(home, 'AppData', 'Roaming'))
    vi.stubEnv('ORCA_USER_DATA_PATH', userDataDir)
    vi.stubEnv('ORCA_USER_DATA_DIR', userDataDir)
    vi.stubEnv('DSH_HOME', '')
  })

  afterEach(() => {
    mockedHome.current = ''
    process.chdir(originalCwd)
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('uses agentHookStatuses from settings.update instead of re-reading canonical disk status', async () => {
    const legacyConfigPath = join(workDir, 'custom-dsh', 'cordis.patch.yml')
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const call = vi.fn(async () => ({
      id: 'runtime-1',
      ok: true,
      result: {
        settings: { agentStatusHooksEnabled: false },
        agentHookStatuses: [
          {
            agent: 'dsh',
            state: 'error',
            configPath: legacyConfigPath,
            managedHooksPresent: false,
            detail: 'EACCES: permission denied'
          }
        ]
      },
      _meta: { runtimeId: 'local' }
    }))
    const client = makeFakeClient(call)

    await AGENT_HOOK_HANDLERS['agent hooks off']({
      client,
      cwd: workDir,
      flags: new Map(),
      json: true
    })

    expect(call).toHaveBeenCalledWith(
      'settings.update',
      { agentStatusHooksEnabled: false },
      { timeoutMs: 10_000 }
    )
    const parsed: unknown = JSON.parse(String(logSpy.mock.calls[0]?.[0]))
    expect(parsed).toMatchObject({
      ok: true,
      result: {
        enabled: false,
        appliedBy: 'runtime',
        statuses: [
          {
            agent: 'dsh',
            state: 'error',
            configPath: legacyConfigPath,
            detail: 'EACCES: permission denied'
          }
        ]
      }
    })

    logSpy.mockClear()
    await AGENT_HOOK_HANDLERS['agent hooks off']({
      client,
      cwd: workDir,
      flags: new Map(),
      json: false
    })
    expect(String(logSpy.mock.calls[0]?.[0])).toContain(
      `dsh: error (${legacyConfigPath}) - EACCES: permission denied`
    )
  })

  it('falls back to legacy relative DSH disk status when an older runtime omits agentHookStatuses', async () => {
    const legacyConfigPath = join(workDir, 'older-runtime-dsh', 'cordis.patch.yml')
    seedLegacyDshInstall(home, legacyConfigPath)
    vi.stubEnv('DSH_HOME', 'older-runtime-dsh')

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const client = makeFakeClient(async () => ({
      id: 'old-runtime',
      ok: true,
      result: { settings: { agentStatusHooksEnabled: false } },
      _meta: { runtimeId: 'old' }
    }))

    await AGENT_HOOK_HANDLERS['agent hooks off']({
      client,
      cwd: workDir,
      flags: new Map(),
      json: true
    })

    const parsed: unknown = JSON.parse(String(logSpy.mock.calls[0]?.[0]))
    expect(parsed).toMatchObject({
      ok: true,
      result: {
        enabled: false,
        appliedBy: 'runtime',
        statuses: expect.arrayContaining([
          expect.objectContaining({
            agent: 'dsh',
            state: 'installed',
            configPath: legacyConfigPath
          })
        ])
      }
    })
  })
})
