import { mkdtempSync, rmSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJson } from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import {
  getManagedCommand,
  getManagedHookDefinition,
  getPosixManagedCommand
} from './copilot-managed-hook-definitions'
import { getManagedScript, getManagedScriptPath } from './copilot-managed-script'
import { CopilotHookService } from './hook-service'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async (original) => ({
  ...(await original<typeof NodeOs>()),
  homedir: homedirMock
}))

const LEGACY_EVENTS =
  'SessionStart SessionEnd UserPromptSubmit PreToolUse PostToolUse PostToolUseFailure subagentStart SubagentStop PreCompact Stop ErrorOccurred PermissionRequest Notification'.split(
    ' '
  )
const NATIVE_EVENTS =
  'agentStop errorOccurred notification permissionRequest postToolUse postToolUseFailure preCompact preToolUse sessionEnd sessionStart subagentStart subagentStop userPromptSubmitted'.split(
    ' '
  )
const USER_HOOK = { type: 'command', bash: 'echo mine', timeoutSec: 3 }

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
  expect(Object.keys(hooks).sort()).toEqual([...NATIVE_EVENTS, 'Stop'].sort())
  expect(hooks.Stop).toEqual([USER_HOOK])
  for (const event of NATIVE_EVENTS) {
    expect(hooks[event]).toHaveLength(1)
  }
}

describe('CopilotHookService', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-copilot-hooks-'))
    homedirMock.mockReturnValue(home)
    vi.stubEnv('COPILOT_HOME', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(home, { recursive: true, force: true })
  })

  it('migrates managed Local event names to native Copilot events locally and remotely', async () => {
    const configPath = join(home, '.copilot', 'hooks', 'orca.json')
    const scriptPath = getManagedScriptPath()
    writeManagedScript(scriptPath, getManagedScript())
    writeLegacyConfig(configPath, (event) =>
      getManagedHookDefinition(getManagedCommand(scriptPath, event))
    )

    const service = new CopilotHookService()
    expect(service.install().state).toBe('installed')
    expectNativeHooks(configPath)
    // Reinstalling must neither duplicate managed entries nor drop the user's own.
    expect(service.install().state).toBe('installed')
    expectNativeHooks(configPath)

    const remoteHome = join(home, 'remote')
    const remoteConfigPath = join(remoteHome, '.copilot', 'hooks', 'orca.json')
    const remoteScriptPath = `${remoteHome.replaceAll('\\', '/')}/.orca/agent-hooks/copilot-hook.sh`
    writeLegacyConfig(remoteConfigPath, (event) => ({
      type: 'command',
      bash: getPosixManagedCommand(remoteScriptPath, event),
      timeoutSec: 5
    }))
    expect((await service.installRemote(localDiskSftp(), remoteHome)).state).toBe('installed')
    expectNativeHooks(remoteConfigPath)
  })
})
