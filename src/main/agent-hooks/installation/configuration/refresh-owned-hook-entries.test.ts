import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { ManagedAgentHookTarget } from '../../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import {
  POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND
} from '../scripts/hook-stdin-contract'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import { CLAUDE_HOOK_SETTINGS, getManagedScriptPath } from '../../../claude/hooks/hook-settings'
import { getManagedEventHook } from '../../../claude/hooks/claude-managed-event-hook'
import * as hookControls from '../managed-agent-hook-controls'

type PresenceState = { state: 'found' | 'not_found' | 'unknown'; executablePath?: string }

type TestHooks = {
  sandboxHome: string
  presenceByAgent: Partial<Record<ManagedAgentHookTarget['agent'], PresenceState>>
  onAsyncReadFile: ((path: string, content: string) => void | Promise<void>) | null
  onBeforeTempWrite: ((path: string) => void) | null
  readFileCalls: string[]
  syncReadFileCalls: string[]
  readdirCalls: string[]
  writeFileSyncCalls: string[]
  renameCalls: string[]
}

const hooks: TestHooks = vi.hoisted((): TestHooks => ({
  sandboxHome: '',
  presenceByAgent: {},
  onAsyncReadFile: null,
  onBeforeTempWrite: null,
  readFileCalls: [],
  syncReadFileCalls: [],
  readdirCalls: [],
  writeFileSyncCalls: [],
  renameCalls: []
}))

vi.mock('node:os', async (original) => {
  const os = await original<typeof NodeOs>()
  return { ...os, homedir: () => hooks.sandboxHome || os.homedir() }
})

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>()
  return {
    ...fs,
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      if (typeof args[0] === 'string') {
        hooks.syncReadFileCalls.push(args[0])
      }
      return fs.readFileSync(...args)
    },
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      if (typeof args[0] === 'string') {
        hooks.writeFileSyncCalls.push(args[0])
        if (args[0].endsWith('.tmp') && hooks.onBeforeTempWrite) {
          hooks.onBeforeTempWrite(args[0])
        }
      }
      return fs.writeFileSync(...args)
    }
  }
})

vi.mock('node:fs/promises', async (original) => {
  const fsp = await original<typeof NodeFsPromises>()
  return {
    ...fsp,
    readFile: async (...args: Parameters<typeof fsp.readFile>) => {
      const target = typeof args[0] === 'string' ? args[0] : ''
      if (target) {
        hooks.readFileCalls.push(target)
      }
      const result = await fsp.readFile(...args)
      if (target && typeof result === 'string' && hooks.onAsyncReadFile) {
        await hooks.onAsyncReadFile(target, result)
      }
      return result
    },
    readdir: async (...args: Parameters<typeof fsp.readdir>) => {
      if (typeof args[0] === 'string') {
        hooks.readdirCalls.push(args[0])
      }
      return fsp.readdir(...args)
    },
    writeFile: async (...args: Parameters<typeof fsp.writeFile>) => {
      if (typeof args[0] === 'string' && args[0].endsWith('.tmp') && hooks.onBeforeTempWrite) {
        hooks.onBeforeTempWrite(args[0])
      }
      return fsp.writeFile(...args)
    },
    rename: async (...args: Parameters<typeof fsp.rename>) => {
      if (typeof args[1] === 'string') {
        hooks.renameCalls.push(args[1])
      }
      return fsp.rename(...args)
    }
  }
})

vi.mock('../local-agent-cli-presence', () => ({
  detectLocalManagedAgentCliPresence: vi.fn(async (targets: readonly ManagedAgentHookTarget[]) =>
    Object.fromEntries(
      targets.map((target) => [
        target.agent,
        hooks.presenceByAgent[target.agent] ?? { state: 'not_found' as const }
      ])
    )
  )
}))

// Frozen legacy ffe5f7c74e4 Claude lifecycle command (no leading early-exit pane guard).
const FFE5_CLAUDE_PS_B64 =
  'JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsAIABpAGYAIAAoAC0AbgBvAHQAIAAoACQAZQBuAHYAOgBPAFIAQwBBAF8AUABBAE4ARQBfAEsARQBZACAALQBvAHIAIAAkAGUAbgB2ADoATwBSAEMAQQBfAEEARwBFAE4AVABfAFAAQQBOAEUAKQApACAAewAgAFcAcgBpAHQAZQAtAE8AdQB0AHAAdQB0ACAAJwB7AH0AJwA7ACAAZQB4AGkAdAAgADAAIAB9ADsAIAB0AHIAeQAgAHsAIABTAGUAdAAtAEUAeABlAGMAdQB0AGkAbwBuAFAAbwBsAGkAYwB5ACAALQBTAGMAbwBwAGUAIABQAHIAbwBjAGUAcwBzACAALQBFAHgAZQBjAHUAdABpAG8AbgBQAG8AbABpAGMAeQAgAEIAeQBwAGEAcwBzACAALQBGAG8AcgBjAGUAIAAtAEUAcgByAG8AcgBBAGMAdABpAG8AbgAgAFMAaQBsAGUAbgB0AGwAeQBDAG8AbgB0AGkAbgB1AGUAIAB9ACAAYwBhAHQAYwBoACAAewB9ADsAIAAkAGgAbwBtAGUAUABhAHQAaAAgAD0AIAAkAGUAbgB2ADoASABPAE0ARQAgAC0AcgBlAHAAbABhAGMAZQAgACcAXgAvACgAWwBBAC0AWgBhAC0AegBdACkALwAnACwAIAAnACQAMQA6AC8AJwA7ACAAJABzAGMAcgBpAHAAdABQAGEAdABoACAAPQAgAEoAbwBpAG4ALQBQAGEAdABoACAAJABoAG8AbQBlAFAAYQB0AGgAIAAnAC4AbwByAGMAYQBcAGEAZwBlAG4AdAAtAGgAbwBvAGsAcwBcAGMAbABhAHUAZABlAC0AaABvAG8AawAuAGMAbQBkACcAOwAgAGkAZgAgACgAVABlAHMAdAAtAFAAYQB0AGgAIAAtAEwAaQB0AGUAcgBhAGwAUABhAHQAaAAgACQAcwBjAHIAaQBwAHQAUABhAHQAaAAgAC0AUABhAHQAaABUAHkAcABlACAATABlAGEAZgApACAAewAgACYAIAAkAHMAYwByAGkAcAB0AFAAYQB0AGgAOwAgAGUAeABpAHQAIAAkAEwAQQBTAFQARQBYAEkAVABDAE8ARABFACAAfQA7ACAAVwByAGkAdABlAC0ATwB1AHQAcAB1AHQAIAAnAHsAfQAnADsAIABpAGYAIAAoAC0AbgBvAHQAIAAkAGUAbgB2ADoATwBSAEMAQQBfAEEARwBFAE4AVABfAEgATwBPAEsAXwBQAE8AUgBUACAALQBvAHIAIAAtAG4AbwB0ACAAJABlAG4AdgA6AE8AUgBDAEEAXwBBAEcARQBOAFQAXwBIAE8ATwBLAF8AVABPAEsARQBOACAALQBvAHIAIAAtAG4AbwB0ACAAJABlAG4AdgA6AE8AUgBDAEEAXwBQAEEATgBFAF8ASwBFAFkAKQAgAHsAIABlAHgAaQB0ACAAMAAgAH0AOwAgAFsAQwBvAG4AcwBvAGwAZQBdADoAOgBJAG4ALgBSAGUAYQBkAFQAbwBFAG4AZAAoACkAIAB8ACAATwB1AHQALQBOAHUAbABsADsAIABlAHgAaQB0ACAAMAA='
const LEGACY_CLAUDE_CMD = `if [ -z "\${HOME-}" ]; then case "\${OSTYPE-}" in msys*|cygwin*|win32*) printf '{}\\n'; if [ -z "\${ORCA_AGENT_HOOK_PORT-}" ] || [ -z "\${ORCA_AGENT_HOOK_TOKEN-}" ] || [ -z "\${ORCA_PANE_KEY-}" ]; then exit 0; fi; ${POSIX_HOOK_STDIN_DRAIN_COMMAND} ;; *) ${POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND} ;; esac; else case "\${OSTYPE-}" in msys*|cygwin*|win32*) if [ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] && [ -f "\${HOME-}/.orca/agent-hooks/claude-hook.cmd" ]; then case "\${HOME-}" in *\\&*|*\\^*|*\\(*|*\\)*|*\\;*|*,*|*=*|*%*|*\\!*) if [ -f "\${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe" ]; then "\${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe" -NoProfile -EncodedCommand ${FFE5_CLAUDE_PS_B64}; else printf '{}\\n'; if [ -z "\${ORCA_AGENT_HOOK_PORT-}" ] || [ -z "\${ORCA_AGENT_HOOK_TOKEN-}" ] || [ -z "\${ORCA_PANE_KEY-}" ]; then exit 0; fi; ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi ;; *) "\${HOME-}/.orca/agent-hooks/claude-hook.cmd" ;; esac; else printf '{}\\n'; if [ -z "\${ORCA_AGENT_HOOK_PORT-}" ] || [ -z "\${ORCA_AGENT_HOOK_TOKEN-}" ] || [ -z "\${ORCA_PANE_KEY-}" ]; then exit 0; fi; ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi ;; *) if [ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] && [ -f "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -r "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -x "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ]; then ${HOOK_PARENT_CAPTURE}/bin/sh "\${HOME-}/.orca/agent-hooks/claude-hook.sh"; else ${POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND}; fi ;; esac; fi`

function legacyGeminiCmd(scriptPath: string): string {
  return `if [ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] && [ -f '${scriptPath}' ] && [ -r '${scriptPath}' ] && [ -x '${scriptPath}' ]; then /bin/sh '${scriptPath}'; else printf '%s\\n' '{}'; ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
}

const REAL_HOME = process.env.HOME ?? process.env.USERPROFILE ?? ''
const ENV_KEYS = ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'] as const

describe.skipIf(process.platform === 'win32')('owned hook entry in-place startup refresh', () => {
  let sandbox = ''
  let userData = ''
  let savedEnv: Record<(typeof ENV_KEYS)[number], string | undefined> = {
    HOME: undefined,
    USERPROFILE: undefined,
    CODEX_HOME: undefined,
    CLAUDE_CONFIG_DIR: undefined
  }

  function seedManagedScript(fileName: string): string {
    const dir = join(sandbox, '.orca', 'agent-hooks')
    mkdirSync(dir, { recursive: true })
    const scriptPath = join(dir, fileName)
    writeFileSync(scriptPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    return scriptPath
  }

  function claudeSettingsPath(): string {
    return join(sandbox, 'settings.json')
  }

  function geminiSettingsPath(): string {
    const dir = join(sandbox, '.gemini')
    mkdirSync(dir, { recursive: true })
    return join(dir, 'settings.json')
  }

  function seedClaudeProfile(id: string, config: Record<string, unknown>): string {
    const home = join(userData, 'claude-profiles', id, 'home')
    mkdirSync(home, { recursive: true })
    const file = join(home, 'settings.json')
    writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
    return file
  }

  function resetCounters(): void {
    hooks.readFileCalls = []
    hooks.syncReadFileCalls = []
    hooks.readdirCalls = []
    hooks.writeFileSyncCalls = []
    hooks.renameCalls = []
  }

  beforeEach(() => {
    savedEnv = {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      CODEX_HOME: process.env.CODEX_HOME,
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR
    }
    sandbox = mkdtempSync(join(tmpdir(), 'orca-hook-refresh-'))
    const resolvedSandbox = resolve(sandbox)
    const resolvedTmp = resolve(tmpdir())
    const resolvedRealHome = REAL_HOME ? resolve(REAL_HOME) : ''
    if (
      !resolvedSandbox.startsWith(resolvedTmp) ||
      (resolvedRealHome && resolvedSandbox === resolvedRealHome)
    ) {
      throw new Error(`Refusing unsafe test sandbox path: ${sandbox}`)
    }
    hooks.sandboxHome = sandbox
    hooks.presenceByAgent = {}
    hooks.onAsyncReadFile = null
    hooks.onBeforeTempWrite = null
    for (const key of ENV_KEYS) {
      process.env[key] = sandbox
    }
    userData = join(sandbox, 'userdata')
    mkdirSync(userData, { recursive: true })
    setAppEnvironment({
      getPath: (name) => (name === 'userData' ? userData : sandbox),
      getAppPath: () => sandbox,
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: () => undefined,
      exit: () => undefined,
      getAppMetrics: () => []
    })
    resetCounters()
  })

  afterEach(() => {
    hooks.onAsyncReadFile = null
    hooks.onBeforeTempWrite = null
    hooks.sandboxHome = ''
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = savedEnv[key]
      }
    }
    const resolvedSandbox = resolve(sandbox)
    const resolvedTmp = resolve(tmpdir())
    const resolvedRealHome = REAL_HOME ? resolve(REAL_HOME) : ''
    if (
      sandbox &&
      resolvedSandbox.startsWith(resolvedTmp) &&
      resolvedSandbox !== resolvedTmp &&
      (!resolvedRealHome || resolvedSandbox !== resolvedRealHome)
    ) {
      rmSync(sandbox, { recursive: true, force: true })
    }
    sandbox = ''
  })

  it('1. ownership: never touches user commands at foreign agent-hooks paths or composite commands', async () => {
    const claudeScript = seedManagedScript('claude-hook.sh')
    const geminiScript = seedManagedScript('gemini-hook.sh')
    const foreignClaude = '/bin/sh /opt/company/agent-hooks/claude-hook.sh'
    const foreignGemini = '/bin/sh /opt/company/agent-hooks/gemini-hook.sh'
    const compositeClaude = `${LEGACY_CLAUDE_CMD}; echo user`
    const compositeGemini = `${legacyGeminiCmd(geminiScript)}; echo user`

    const claudeRaw = `${JSON.stringify(
      {
        hooks: {
          Stop: [
            {
              hooks: [
                { type: 'command', command: foreignClaude },
                { type: 'command', command: compositeClaude }
              ]
            }
          ]
        }
      },
      null,
      2
    )}\n`
    const geminiRaw = `${JSON.stringify(
      {
        hooks: {
          BeforeAgent: [
            {
              hooks: [
                { type: 'command', command: foreignGemini },
                { type: 'command', command: compositeGemini }
              ]
            }
          ]
        }
      },
      null,
      2
    )}\n`
    writeFileSync(claudeSettingsPath(), claudeRaw)
    writeFileSync(geminiSettingsPath(), geminiRaw)
    expect(claudeScript).toBe(getManagedScriptPath(CLAUDE_HOOK_SETTINGS))

    await hookControls.installManagedAgentHooks(
      { agentStatusHooksEnabled: true },
      { agents: ['claude', 'gemini'] }
    )

    expect(readFileSync(claudeSettingsPath(), 'utf8')).toBe(claudeRaw)
    expect(readFileSync(geminiSettingsPath(), 'utf8')).toBe(geminiRaw)
  })

  it('2. in place: replaces only the owned command while preserving matcher, order, siblings, and user fields', async () => {
    const claudeScript = seedManagedScript('claude-hook.sh')
    const geminiScript = seedManagedScript('gemini-hook.sh')
    const qoderScript = seedManagedScript('qoder-hook.sh')
    const userBefore = { type: 'command', command: '/usr/local/bin/before.sh' }
    const userAfter = { type: 'command', command: '/usr/local/bin/after.sh' }

    writeFileSync(
      claudeSettingsPath(),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: 'Bash',
              customDef: 'keep-def',
              hooks: [
                userBefore,
                {
                  type: 'command',
                  command: LEGACY_CLAUDE_CMD,
                  timeout: 42,
                  customHook: 'keep-hook'
                },
                userAfter
              ]
            }
          ]
        }
      })
    )
    writeFileSync(
      geminiSettingsPath(),
      JSON.stringify({
        hooks: {
          BeforeTool: [
            {
              matcher: 'Bash',
              customDef: 'keep-gemini-def',
              hooks: [
                userBefore,
                {
                  type: 'command',
                  command: legacyGeminiCmd(geminiScript),
                  timeout: 42000,
                  async: true,
                  customHook: 'keep-gemini-hook'
                },
                userAfter
              ]
            }
          ]
        }
      })
    )
    const qoderDir = join(sandbox, '.qoder')
    mkdirSync(qoderDir, { recursive: true })
    const qoderSettingsPath = join(qoderDir, 'settings.json')
    writeFileSync(
      qoderSettingsPath,
      JSON.stringify({
        hooks: {
          PreToolUse: [{ hooks: [{ type: 'command', command: `/bin/sh '${qoderScript}'` }] }]
        }
      })
    )

    await hookControls.installManagedAgentHooks(
      { agentStatusHooksEnabled: true },
      { agents: ['claude', 'gemini', 'qoder'] }
    )

    const claudeAfter = JSON.parse(readFileSync(claudeSettingsPath(), 'utf8'))
    const expectedClaude = getManagedEventHook('PreToolUse', claudeScript, CLAUDE_HOOK_SETTINGS)
    expect(Object.keys(claudeAfter.hooks)).toEqual(['PreToolUse'])
    expect(claudeAfter.hooks.PreToolUse).toEqual([
      {
        matcher: 'Bash',
        customDef: 'keep-def',
        hooks: [
          userBefore,
          {
            type: 'command',
            command: expectedClaude.command,
            timeout: 42,
            customHook: 'keep-hook'
          },
          userAfter
        ]
      }
    ])

    const geminiAfter = JSON.parse(readFileSync(geminiSettingsPath(), 'utf8'))
    expect(Object.keys(geminiAfter.hooks)).toEqual(['BeforeTool'])
    expect(geminiAfter.hooks.BeforeTool).toHaveLength(1)
    expect(geminiAfter.hooks.BeforeTool[0]).toMatchObject({
      matcher: 'Bash',
      customDef: 'keep-gemini-def'
    })
    expect(geminiAfter.hooks.BeforeTool[0].hooks[0]).toEqual(userBefore)
    expect(geminiAfter.hooks.BeforeTool[0].hooks[1]).toMatchObject({
      type: 'command',
      timeout: 42000,
      async: true,
      customHook: 'keep-gemini-hook'
    })
    expect(geminiAfter.hooks.BeforeTool[0].hooks[1].command).toMatch(
      /^\[ -n "\$\{ORCA_PANE_KEY-\}\$\{ORCA_AGENT_PANE-\}" \] \|\| \{ printf '%s\\n' '\{\}'; exit 0; \}; /
    )
    expect(geminiAfter.hooks.BeforeTool[0].hooks[2]).toEqual(userAfter)

    // Qoder PreToolUse must not gain a Claude "*" matcher.
    const qoderAfter = JSON.parse(readFileSync(qoderSettingsPath, 'utf8'))
    expect(qoderAfter.hooks.PreToolUse[0].matcher).toBeUndefined()
  })

  it('3. known events only: leaves unknown event keys and empty unknown arrays untouched', async () => {
    seedManagedScript('claude-hook.sh')
    const geminiScript = seedManagedScript('gemini-hook.sh')
    const legacyGemini = legacyGeminiCmd(geminiScript)

    writeFileSync(
      claudeSettingsPath(),
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: 'command', command: LEGACY_CLAUDE_CMD }] }],
          FutureEvent: [
            { matcher: 'Bash', hooks: [{ type: 'command', command: LEGACY_CLAUDE_CMD }] }
          ],
          UnknownEmpty: []
        }
      })
    )
    writeFileSync(
      geminiSettingsPath(),
      JSON.stringify({
        hooks: {
          BeforeAgent: [{ hooks: [{ type: 'command', command: legacyGemini }] }],
          FutureEvent: [{ hooks: [{ type: 'command', command: legacyGemini }] }],
          UnknownEmpty: []
        }
      })
    )

    await hookControls.installManagedAgentHooks(
      { agentStatusHooksEnabled: true },
      { agents: ['claude', 'gemini'] }
    )

    const claudeAfter = JSON.parse(readFileSync(claudeSettingsPath(), 'utf8'))
    expect(claudeAfter.hooks.FutureEvent).toEqual([
      { matcher: 'Bash', hooks: [{ type: 'command', command: LEGACY_CLAUDE_CMD }] }
    ])
    expect(claudeAfter.hooks.UnknownEmpty).toEqual([])

    const geminiAfter = JSON.parse(readFileSync(geminiSettingsPath(), 'utf8'))
    expect(geminiAfter.hooks.FutureEvent).toEqual([
      { hooks: [{ type: 'command', command: legacyGemini }] }
    ])
    expect(geminiAfter.hooks.UnknownEmpty).toEqual([])
  })

  it('4. concurrency: skips publication when a concurrent user save lands between read and write', async () => {
    seedManagedScript('claude-hook.sh')
    const geminiScript = seedManagedScript('gemini-hook.sh')
    const cPath = claudeSettingsPath()
    const gPath = geminiSettingsPath()

    writeFileSync(
      cPath,
      JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: 'command', command: LEGACY_CLAUDE_CMD }] }] }
      })
    )
    writeFileSync(
      gPath,
      JSON.stringify({
        hooks: {
          BeforeAgent: [{ hooks: [{ type: 'command', command: legacyGeminiCmd(geminiScript) }] }]
        }
      })
    )

    const userClaudeSave = '{"theme":"saved-after-read","hooks":{}}\n'
    const userGeminiSave = '{"savedByUser":true,"hooks":{}}\n'
    const injected = new Set<string>()
    hooks.onBeforeTempWrite = (tmpPath) => {
      if (
        tmpPath.startsWith(sandbox) &&
        !tmpPath.includes('.gemini') &&
        !tmpPath.includes('.orca') &&
        !injected.has(cPath)
      ) {
        injected.add(cPath)
        writeFileSync(cPath, userClaudeSave)
      }
      if (tmpPath.includes('.gemini') && !injected.has(gPath)) {
        injected.add(gPath)
        writeFileSync(gPath, userGeminiSave)
      }
    }

    await hookControls.installManagedAgentHooks(
      { agentStatusHooksEnabled: true },
      { agents: ['claude', 'gemini'] }
    )

    expect(readFileSync(cPath, 'utf8')).toBe(userClaudeSave)
    expect(readFileSync(gPath, 'utf8')).toBe(userGeminiSave)
  })

  it('5a. enablement: globally-off refreshManagedAgentHookScripts never edits settings', async () => {
    seedManagedScript('claude-hook.sh')
    const geminiScript = seedManagedScript('gemini-hook.sh')
    const cPath = claudeSettingsPath()
    const gPath = geminiSettingsPath()
    const profile1 = seedClaudeProfile('p1', {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: LEGACY_CLAUDE_CMD }] }] }
    })

    const initialClaude = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: LEGACY_CLAUDE_CMD }] }] }
    })
    const initialGemini = JSON.stringify({
      hooks: {
        BeforeAgent: [{ hooks: [{ type: 'command', command: legacyGeminiCmd(geminiScript) }] }]
      }
    })
    const initialProfile1 = readFileSync(profile1, 'utf8')
    writeFileSync(cPath, initialClaude)
    writeFileSync(gPath, initialGemini)

    await hookControls.refreshManagedAgentHookScripts({ resolveWindowsRuntimePath: false })
    expect(readFileSync(cPath, 'utf8')).toBe(initialClaude)
    expect(readFileSync(profile1, 'utf8')).toBe(initialProfile1)
    expect(readFileSync(gPath, 'utf8')).toBe(initialGemini)
  })

  it('5b. enablement: respects live shouldContinue revocation mid-flight and per profile', async () => {
    seedManagedScript('claude-hook.sh')
    const geminiScript = seedManagedScript('gemini-hook.sh')
    const cPath = claudeSettingsPath()
    const gPath = geminiSettingsPath()
    const profile1 = seedClaudeProfile('p1', {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: LEGACY_CLAUDE_CMD }] }] }
    })

    const initialClaude = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: LEGACY_CLAUDE_CMD }] }] }
    })
    const initialGemini = JSON.stringify({
      hooks: {
        BeforeAgent: [{ hooks: [{ type: 'command', command: legacyGeminiCmd(geminiScript) }] }]
      }
    })
    const initialProfile1 = readFileSync(profile1, 'utf8')
    writeFileSync(cPath, initialClaude)
    writeFileSync(gPath, initialGemini)

    let allowGemini = true
    let allowClaude = true
    hooks.onAsyncReadFile = (target) => {
      if (target === gPath) {
        allowGemini = false
      }
      if (target === profile1) {
        allowClaude = false
      }
    }

    await hookControls.installManagedAgentHooks(
      { agentStatusHooksEnabled: true },
      {
        agents: ['gemini', 'claude'],
        shouldContinue: (agent) => (agent === 'gemini' ? allowGemini : allowClaude)
      }
    )

    // Gemini flipped during read: must not publish.
    expect(readFileSync(gPath, 'utf8')).toBe(initialGemini)
    // Claude default migrated while enabled; profile1 flipped during its read: must not publish.
    expect(readFileSync(cPath, 'utf8')).not.toBe(initialClaude)
    expect(readFileSync(profile1, 'utf8')).toBe(initialProfile1)
  })

  it('6. robustness: preserves null/malformed siblings and migrates valid entries across profiles', async () => {
    seedManagedScript('claude-hook.sh')
    const geminiScript = seedManagedScript('gemini-hook.sh')
    const legacyGemini = legacyGeminiCmd(geminiScript)
    const cPath = claudeSettingsPath()
    const gPath = geminiSettingsPath()

    writeFileSync(
      cPath,
      JSON.stringify({
        hooks: {
          Stop: [null, { hooks: [null, { type: 'command', command: LEGACY_CLAUDE_CMD }] }]
        }
      })
    )
    const profileAfter = seedClaudeProfile('p-valid', {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: LEGACY_CLAUDE_CMD }] }] }
    })
    writeFileSync(
      gPath,
      JSON.stringify({
        hooks: {
          BeforeAgent: [null, { hooks: [null, { type: 'command', command: legacyGemini }] }]
        }
      })
    )

    await hookControls.installManagedAgentHooks(
      { agentStatusHooksEnabled: true },
      { agents: ['claude', 'gemini'] }
    )

    const claudeAfter = JSON.parse(readFileSync(cPath, 'utf8'))
    expect(claudeAfter.hooks.Stop[0]).toBeNull()
    expect(claudeAfter.hooks.Stop[1].hooks[0]).toBeNull()
    expect(claudeAfter.hooks.Stop[1].hooks[1].command).not.toBe(LEGACY_CLAUDE_CMD)

    const profileAfterParsed = JSON.parse(readFileSync(profileAfter, 'utf8'))
    expect(profileAfterParsed.hooks.Stop[0].hooks[0].command).not.toBe(LEGACY_CLAUDE_CMD)

    const geminiAfter = JSON.parse(readFileSync(gPath, 'utf8'))
    expect(geminiAfter.hooks.BeforeAgent[0]).toBeNull()
    expect(geminiAfter.hooks.BeforeAgent[1].hooks[0]).toBeNull()
    expect(geminiAfter.hooks.BeforeAgent[1].hooks[1].command).not.toBe(legacyGemini)
  })

  it('7. cost: skips settings when no script exists, avoids second write when CLI is found, and bounds reads/parses at N=1 and N=10 profiles', async () => {
    const cPath = claudeSettingsPath()
    const gPath = geminiSettingsPath()

    // (a) No managed scripts exist -> zero settings reads or parses.
    writeFileSync(
      cPath,
      JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: 'command', command: LEGACY_CLAUDE_CMD }] }] }
      })
    )
    writeFileSync(
      gPath,
      JSON.stringify({
        hooks: {
          BeforeAgent: [
            {
              hooks: [
                {
                  type: 'command',
                  command: legacyGeminiCmd(join(sandbox, '.orca', 'agent-hooks', 'gemini-hook.sh'))
                }
              ]
            }
          ]
        }
      })
    )
    resetCounters()
    await hookControls.installManagedAgentHooks(
      { agentStatusHooksEnabled: true },
      { agents: ['claude', 'gemini'] }
    )
    expect(hooks.readFileCalls.filter((p) => p.endsWith('settings.json'))).toEqual([])
    expect(hooks.syncReadFileCalls.filter((p) => p.endsWith('settings.json'))).toEqual([])

    // (b) CLI detected (found) -> full install runs once with no pre-scan and no second write.
    seedManagedScript('gemini-hook.sh')
    hooks.presenceByAgent = { gemini: { state: 'found' } }
    resetCounters()
    const [geminiStatus] = await hookControls.installManagedAgentHooks(
      { agentStatusHooksEnabled: true },
      { agents: ['gemini'] }
    )
    expect(geminiStatus.state).toBe('installed')
    expect(hooks.readFileCalls.filter((p) => p === gPath)).toEqual([])
    // Only the single full-install write (no refresh async write + full-install double write).
    expect(hooks.renameCalls.filter((p) => p === gPath)).toEqual([])
    expect(
      hooks.writeFileSyncCalls.filter((p) => p.startsWith(join(sandbox, '.gemini')))
    ).toHaveLength(1)

    // (c) CLI not detected, managed script exists: prove exact counts at N=1 and N=10 profiles.
    hooks.presenceByAgent = {}
    const claudeScript = seedManagedScript('claude-hook.sh')
    const currentClaudeCmd = getManagedEventHook('Stop', claudeScript, CLAUDE_HOOK_SETTINGS).command
    const currentConfig = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: currentClaudeCmd }] }] }
    }

    for (const profileCount of [1, 10]) {
      rmSync(join(userData, 'claude-profiles'), { recursive: true, force: true })
      writeFileSync(cPath, `${JSON.stringify(currentConfig, null, 2)}\n`)
      for (let i = 0; i < profileCount; i++) {
        seedClaudeProfile(`p${i}`, currentConfig)
      }
      resetCounters()
      const parseSpy = vi.spyOn(JSON, 'parse')
      try {
        await hookControls.installManagedAgentHooks(
          { agentStatusHooksEnabled: true },
          { agents: ['claude'] }
        )
        const expectedSettingsFiles = 1 + profileCount
        expect(hooks.readFileCalls.filter((p) => p.endsWith('settings.json'))).toHaveLength(
          expectedSettingsFiles
        )
        expect(hooks.syncReadFileCalls.filter((p) => p.endsWith('settings.json'))).toHaveLength(0)
        const settingsParses = parseSpy.mock.calls.filter(
          ([text]) => typeof text === 'string' && text.includes('"hooks"')
        )
        expect(settingsParses).toHaveLength(expectedSettingsFiles)
        expect(hooks.readdirCalls.filter((p) => p.endsWith('claude-profiles'))).toHaveLength(1)
        expect(hooks.writeFileSyncCalls.filter((p) => p === claudeScript)).toHaveLength(0)
      } finally {
        parseSpy.mockRestore()
      }
    }

    // Also verify stale migration at N=1 does 1 parse per file and 0 sync script reinstalls or getStatus rereads.
    rmSync(join(userData, 'claude-profiles'), { recursive: true, force: true })
    const staleConfig = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: LEGACY_CLAUDE_CMD }] }] }
    }
    writeFileSync(cPath, `${JSON.stringify(staleConfig, null, 2)}\n`)
    seedClaudeProfile('stale0', staleConfig)
    resetCounters()
    const staleParseSpy = vi.spyOn(JSON, 'parse')
    try {
      await hookControls.installManagedAgentHooks(
        { agentStatusHooksEnabled: true },
        { agents: ['claude'] }
      )
      expect(hooks.syncReadFileCalls.filter((p) => p.endsWith('settings.json'))).toHaveLength(0)
      const staleSettingsParses = staleParseSpy.mock.calls.filter(
        ([text]) => typeof text === 'string' && text.includes('"hooks"')
      )
      expect(staleSettingsParses).toHaveLength(2)
      expect(hooks.writeFileSyncCalls.filter((p) => p === claudeScript)).toHaveLength(0)
      expect(hooks.readdirCalls.filter((p) => p.endsWith('claude-profiles'))).toHaveLength(1)
    } finally {
      staleParseSpy.mockRestore()
    }

    // (d) Claude CLI found with 1 profile: default home skips refresh (full install owns it); profile refreshes in place.
    rmSync(join(userData, 'claude-profiles'), { recursive: true, force: true })
    writeFileSync(cPath, `${JSON.stringify(staleConfig, null, 2)}\n`)
    const foundProfile = seedClaudeProfile('found-p0', staleConfig)
    hooks.presenceByAgent = { claude: { state: 'found' } }
    resetCounters()
    await hookControls.installManagedAgentHooks(
      { agentStatusHooksEnabled: true },
      { agents: ['claude'] }
    )
    expect(hooks.readFileCalls.filter((p) => p === cPath)).toEqual([])
    expect(hooks.renameCalls.filter((p) => p === cPath)).toEqual([])
    expect(hooks.renameCalls.filter((p) => p === foundProfile)).toHaveLength(1)
    expect(JSON.parse(readFileSync(foundProfile, 'utf8')).hooks.Stop[0].hooks[0].command).toBe(
      currentClaudeCmd
    )
  })
})
