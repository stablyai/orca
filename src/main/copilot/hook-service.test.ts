import { mkdtempSync, rmSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { wrapWindowsHookCommand } from '../agent-hooks/installation/commands/windows-hook-command'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJson } from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { getManagedCommand, getManagedHookDefinition } from './copilot-managed-hook-definitions'
import { getManagedScriptPath } from './copilot-managed-script'
import { CopilotHookService } from './hook-service'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async (original) => ({
  ...(await original<typeof NodeOs>()),
  homedir: homedirMock
}))

// The keys and command event names of every orca.json written before native keys.
const LEGACY_EVENTS =
  'SessionStart SessionEnd UserPromptSubmit PreToolUse PostToolUse PostToolUseFailure subagentStart SubagentStop PreCompact Stop ErrorOccurred PermissionRequest Notification'.split(
    ' '
  )
const NATIVE_KEYS =
  'agentStop errorOccurred notification permissionRequest postToolUse postToolUseFailure preToolUse sessionEnd sessionStart userPromptSubmitted'.split(
    ' '
  )
const USER_HOOK: HookDefinition = { type: 'command', bash: 'echo mine', timeoutSec: 3 }

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-copilot-hooks-'))
  homedirMock.mockReturnValue(home)
  vi.stubEnv('COPILOT_HOME', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

function writeLegacyConfig(
  configPath: string,
  definitionFor: (event: string) => HookDefinition
): void {
  writeHooksJson(configPath, {
    version: 1,
    hooks: {
      ...Object.fromEntries(LEGACY_EVENTS.map((event) => [event, [definitionFor(event)]])),
      Stop: [USER_HOOK, definitionFor('Stop')]
    }
  })
}

function expectNativeHooks(configPath: string): void {
  const hooks = readHooksJson(configPath)?.hooks ?? {}
  expect(Object.keys(hooks).sort()).toEqual([...NATIVE_KEYS, 'Stop'].sort())
  expect(hooks.Stop).toEqual([USER_HOOK])
  for (const key of NATIVE_KEYS) {
    expect(hooks[key]).toHaveLength(1)
  }
}

it('moves managed hooks to native keys once, keeps user hooks, and removes only its own', () => {
  const configPath = join(home, '.copilot', 'hooks', 'orca.json')
  writeLegacyConfig(configPath, (event) =>
    getManagedHookDefinition(getManagedCommand(getManagedScriptPath(), event))
  )

  const service = new CopilotHookService()
  expect(service.install().state).toBe('installed')
  expect(service.install().state).toBe('installed')
  expectNativeHooks(configPath)

  expect(service.remove().state).toBe('not_installed')
  expect(readHooksJson(configPath)?.hooks).toEqual({ Stop: [USER_HOOK] })
})

it('emits Windows backslash commands on plain SystemRoot and keeps slash output on unsafe SystemRoot', () => {
  const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.stubEnv('SystemRoot', 'C:\\Windows')
  vi.stubEnv('WINDIR', '')
  try {
    const isManaged = createManagedCommandMatcher('copilot-hook.cmd')
    const plainPath = 'C:\\Users\\dev\\.orca\\agent-hooks\\copilot-hook.cmd'
    const plainPreTool = getManagedCommand(plainPath, 'PreToolUse')
    expect(plainPreTool).toBe(
      'C:\\Windows\\System32\\cmd.exe /d /c C:\\Users\\dev\\.orca\\agent-hooks\\copilot-hook.cmd PreToolUse'
    )
    expect(getManagedCommand(plainPath, 'subagentStart')).toBe(
      'C:\\Windows\\System32\\cmd.exe /d /c C:\\Users\\dev\\.orca\\agent-hooks\\copilot-hook.cmd subagentStart'
    )
    expect(isManaged(plainPreTool)).toBe(true)

    const fallbackPaths = [
      'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\copilot-hook.cmd',
      'C:\\Users\\A&B\\.orca\\agent-hooks\\copilot-hook.cmd'
    ]
    for (const scriptPath of fallbackPaths) {
      const encodedPayload = wrapWindowsHookCommand(scriptPath, {
        ORCA_COPILOT_HOOK_EVENT: 'PreToolUse'
      }).split(' -EncodedCommand ')[1]
      const command = getManagedCommand(scriptPath, 'PreToolUse')
      expect(command).toBe(
        `C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -EncodedCommand ${encodedPayload}`
      )
      expect(isManaged(command)).toBe(true)
    }

    for (const unsafeRoot of ['C:\\Win&Dir', 'C:\\Win Dir']) {
      vi.stubEnv('SystemRoot', unsafeRoot)
      const slashRoot = unsafeRoot.replaceAll('\\', '/')
      expect(getManagedCommand(plainPath, 'PreToolUse')).toBe(
        `${slashRoot}/System32/cmd.exe /d /c C:/Users/dev/.orca/agent-hooks/copilot-hook.cmd PreToolUse`
      )
      expect(getManagedCommand(fallbackPaths[0], 'PreToolUse')).toBe(
        wrapWindowsHookCommand(fallbackPaths[0], { ORCA_COPILOT_HOOK_EVENT: 'PreToolUse' })
      )
    }
  } finally {
    platformSpy.mockRestore()
  }
})
