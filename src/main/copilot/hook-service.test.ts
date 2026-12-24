import { mkdtempSync, rmSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJson } from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import {
  getManagedCommand,
  getManagedHookDefinition,
  getPosixManagedCommand
} from './copilot-managed-hook-definitions'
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
  'agentStop errorOccurred notification permissionRequest postToolUse postToolUseFailure preCompact preToolUse sessionEnd sessionStart subagentStart subagentStop userPromptSubmitted'.split(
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

it('moves managed hooks to native keys on SSH and WSL hosts', async () => {
  const configPath = join(home, '.copilot', 'hooks', 'orca.json')
  const scriptPath = `${home.replaceAll('\\', '/')}/.orca/agent-hooks/copilot-hook.sh`
  writeLegacyConfig(configPath, (event) => ({
    type: 'command',
    bash: getPosixManagedCommand(scriptPath, event),
    timeoutSec: 5
  }))

  const status = await new CopilotHookService().installRemote(localDiskSftp(), home)
  expect(status.state).toBe('installed')
  expectNativeHooks(configPath)
})

it('still owns every Windows command an earlier version installed', () => {
  const isManaged = createManagedCommandMatcher('copilot-hook.cmd')
  const command = (event: string) =>
    `C:\\Windows\\System32\\cmd.exe /d /c C:\\Users\\dev\\.orca\\agent-hooks\\copilot-hook.cmd ${event}`

  expect(LEGACY_EVENTS.filter((event) => !isManaged(command(event)))).toEqual([])
})

it('keeps a custom PowerShell handler that passes its event to a user script', () => {
  const configPath = join(home, '.copilot', 'hooks', 'orca.json')
  const script =
    "if (Test-Path -LiteralPath 'D:\\tools\\agent-hooks\\copilot-hook.cmd' -PathType Leaf) { & 'D:\\tools\\agent-hooks\\copilot-hook.cmd' 'Stop'; exit $LASTEXITCODE }"
  const encoded = `powershell.exe -NoProfile -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`
  const custom: HookDefinition[] = [script, encoded].map((powershell) => ({
    type: 'command',
    powershell
  }))
  writeHooksJson(configPath, { version: 1, hooks: { agentStop: custom } })

  const service = new CopilotHookService()
  expect(service.install().state).toBe('installed')
  expect(readHooksJson(configPath)?.hooks?.agentStop).toEqual([...custom, expect.anything()])

  expect(service.remove().state).toBe('not_installed')
  expect(readHooksJson(configPath)?.hooks).toEqual({ agentStop: custom })
})
