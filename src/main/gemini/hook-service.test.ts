import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installManagedAgentHooks } from '../agent-hooks/installation/managed-agent-hook-controls'
import { POSIX_HOOK_STDIN_DRAIN_COMMAND } from '../agent-hooks/installation/scripts/hook-stdin-contract'
import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import { GeminiHookService, geminiHookService } from './hook-service'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))
vi.mock('node:os', async (original) => {
  const os = await original<typeof NodeOs>()
  return { ...os, homedir: () => homedirMock() || os.homedir() }
})

describe.skipIf(process.platform === 'win32')('remote Gemini hook install', () => {
  let home = ''
  let settingsPath = ''
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'gemini-remote-hooks-'))
    mkdirSync(join(home, '.gemini'))
    settingsPath = join(home, '.gemini', 'settings.json')
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  it('re-merges onto a settings save that lands while Orca installs its hooks', async () => {
    writeFileSync(settingsPath, JSON.stringify({ theme: 'Default' }))
    let saved = false
    const racingSftp = localDiskSftp({
      onBeforeWrite: (path) => {
        // The user's save lands right before Orca publishes its staged settings file.
        if (!saved && path.startsWith(join(home, '.gemini', '.'))) {
          saved = true
          writeFileSync(settingsPath, JSON.stringify({ theme: 'Dark', mcpServers: { a: {} } }))
        }
      }
    })

    expect(await geminiHookService.installRemote(racingSftp, home)).toMatchObject({
      state: 'installed'
    })
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
    expect(settings).toMatchObject({ theme: 'Dark', mcpServers: { a: {} } })
    expect(Object.keys(settings.hooks).sort()).toEqual([
      'AfterAgent',
      'AfterTool',
      'BeforeAgent',
      'BeforeTool'
    ])
  })
})

describe.skipIf(process.platform === 'win32')('GeminiHookService in-place refresh', () => {
  let home = ''
  let settingsPath = ''
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'gemini-refresh-hooks-'))
    homedirMock.mockReturnValue(home)
    mkdirSync(join(home, '.gemini'), { recursive: true })
    settingsPath = join(home, '.gemini', 'settings.json')
  })
  afterEach(() => {
    homedirMock.mockReset()
    rmSync(home, { recursive: true, force: true })
  })

  it('migrates only existing owned Gemini entries in place and never touches disabled agents', async () => {
    const scriptPath = join(home, '.orca', 'agent-hooks', 'gemini-hook.sh')
    // Genuine ffe5f7c74e4 / v1.4.316 Gemini POSIX wrapper (no leading early-exit guard).
    const legacyGemini = `if [ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] && [ -f '${scriptPath}' ] && [ -r '${scriptPath}' ] && [ -x '${scriptPath}' ]; then /bin/sh '${scriptPath}'; else printf '%s\\n' '{}'; ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    const userHook = { type: 'command', command: '/home/dev/bin/user-gemini.sh' }
    const initialRaw = JSON.stringify({
      hooks: {
        BeforeAgent: [{ hooks: [userHook, { type: 'command', command: legacyGemini }] }]
      }
    })
    writeFileSync(settingsPath, initialRaw)

    // Disabled global or per-agent hooks must not touch settings.json.
    await installManagedAgentHooks({ agentStatusHooksEnabled: false }, { agents: ['gemini'] })
    expect(readFileSync(settingsPath, 'utf8')).toBe(initialRaw)

    await installManagedAgentHooks(
      { agentStatusHooksEnabled: true, disabledTuiAgents: ['gemini'] },
      { agents: ['gemini'] }
    )
    expect(readFileSync(settingsPath, 'utf8')).toBe(initialRaw)

    // Enabled refresh migrates owned BeforeAgent in place without adding absent events.
    const service = new GeminiHookService()
    await service.refreshManagedScripts()

    const after = JSON.parse(readFileSync(settingsPath, 'utf8'))
    expect(Object.keys(after.hooks)).toEqual(['BeforeAgent'])
    const hooks = after.hooks.BeforeAgent.flatMap((d: { hooks?: unknown[] }) => d.hooks ?? [])
    expect(hooks).toHaveLength(2)
    expect(hooks[0]).toEqual(userHook)
    expect(hooks[1].command).toMatch(
      /^\[ -n "\$\{ORCA_PANE_KEY-\}\$\{ORCA_AGENT_PANE-\}" \] \|\| \{ printf '%s\\n' '\{\}'; exit 0; \}; /
    )

    const rawAfter = readFileSync(settingsPath, 'utf8')
    await service.refreshManagedScripts()
    expect(readFileSync(settingsPath, 'utf8')).toBe(rawAfter)
  })
})
