import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { wrapWindowsHookCommand } from '../agent-hooks/installation/commands/windows-hook-command'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJson } from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import {
  COPILOT_HOOKS,
  getManagedCommand,
  getManagedHookDefinition,
  getPosixManagedCommand
} from './copilot-managed-hook-definitions'
import { getManagedScriptPath } from './copilot-managed-script'
import * as fileContentObservation from '../filesystem/file-content-observation'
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

it('preserves slash-form Windows entries when .copilot/settings.json lists disabledHooks or cannot be read', () => {
  const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.stubEnv('SystemRoot', 'C:\\Windows')
  vi.stubEnv('WINDIR', '')
  const readSpy = vi.spyOn(fileContentObservation, 'readObservedFileSync')
  try {
    const configPath = join(home, '.copilot', 'hooks', 'orca.json')
    const settingsPath = join(home, '.copilot', 'settings.json')
    const settingsReadCount = () =>
      readSpy.mock.calls.filter(([filePath]) => filePath === settingsPath).length
    const scriptPath = getManagedScriptPath()
    const priorEntries = Object.fromEntries(
      COPILOT_HOOKS.map(({ configKey, eventName }) => [
        configKey,
        [getManagedHookDefinition(getManagedCommand(scriptPath, eventName, true))]
      ])
    )
    const service = new CopilotHookService()

    // New install uses backslash paths and never reads settings.json.
    mkdirSync(join(home, '.copilot'), { recursive: true })
    const disabledSettings = JSON.stringify({ disabledHooks: ['3a62591f'] }, null, 2)
    writeFileSync(settingsPath, disabledSettings)
    readSpy.mockClear()
    expect(service.install().state).toBe('installed')
    expect(settingsReadCount()).toBe(0)
    for (const key of NATIVE_KEYS) {
      expect(readHooksJson(configPath)?.hooks?.[key]?.[0]?.powershell).toMatch(
        /^C:\\Windows\\System32\\/
      )
    }

    // Status counts slash-form entries as current without reading settings.json.
    writeHooksJson(configPath, { version: 1, hooks: priorEntries })
    readSpy.mockClear()
    expect(service.getStatus().state).toBe('installed')
    expect(settingsReadCount()).toBe(0)

    // Install preserves slash-form entries once per install when disabledHooks is non-empty.
    readSpy.mockClear()
    expect(service.install().state).toBe('installed')
    expect(settingsReadCount()).toBe(1)
    expect(readHooksJson(configPath)?.hooks).toEqual(priorEntries)
    expect(readFileSync(settingsPath, 'utf8')).toBe(disabledSettings)

    // Duplicate slash-form entries collapse to one unchanged slash-form entry, keeping user hooks.
    writeHooksJson(configPath, {
      version: 1,
      hooks: {
        ...priorEntries,
        sessionStart: [
          USER_HOOK,
          priorEntries.sessionStart[0],
          priorEntries.sessionStart[0],
          getManagedHookDefinition(getManagedCommand(scriptPath, 'SessionStart'))
        ]
      }
    })
    expect(service.install().state).toBe('installed')
    expect(readHooksJson(configPath)?.hooks?.sessionStart).toEqual([
      USER_HOOK,
      priorEntries.sessionStart[0]
    ])

    // Missing events still get new backslash paths while existing slash-form entries stay untouched.
    const { notification: _omitted, ...partialPriorEntries } = priorEntries
    writeHooksJson(configPath, { version: 1, hooks: partialPriorEntries })
    readSpy.mockClear()
    expect(service.install().state).toBe('installed')
    expect(settingsReadCount()).toBe(1)
    const afterPartial = readHooksJson(configPath)?.hooks ?? {}
    expect(afterPartial.notification).toEqual([
      getManagedHookDefinition(getManagedCommand(scriptPath, 'Notification'))
    ])
    for (const [key, defs] of Object.entries(partialPriorEntries)) {
      expect(afterPartial[key]).toEqual(defs)
    }

    // Malformed, non-array, or unreadable settings.json also preserves slash-form entries.
    for (const badContent of ['{not valid json', JSON.stringify({ disabledHooks: { a: true } })]) {
      writeHooksJson(configPath, { version: 1, hooks: priorEntries })
      writeFileSync(settingsPath, badContent)
      expect(service.install().state).toBe('installed')
      expect(readHooksJson(configPath)?.hooks).toEqual(priorEntries)
    }
    rmSync(settingsPath)
    mkdirSync(settingsPath)
    writeHooksJson(configPath, { version: 1, hooks: priorEntries })
    expect(service.install().state).toBe('installed')
    expect(readHooksJson(configPath)?.hooks).toEqual(priorEntries)
    rmSync(settingsPath, { recursive: true, force: true })

    // Absent settings.json or empty disabledHooks upgrades slash-form entries in one read.
    for (const content of [null, JSON.stringify({ disabledHooks: [] })]) {
      writeHooksJson(configPath, { version: 1, hooks: priorEntries })
      if (content !== null) {
        writeFileSync(settingsPath, content)
      }
      readSpy.mockClear()
      expect(service.install().state).toBe('installed')
      expect(settingsReadCount()).toBe(1)
      for (const key of NATIVE_KEYS) {
        expect(readHooksJson(configPath)?.hooks?.[key]?.[0]?.powershell).toMatch(
          /^C:\\Windows\\System32\\/
        )
      }
    }
  } finally {
    readSpy.mockRestore()
    platformSpy.mockRestore()
  }
})
