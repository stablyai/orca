import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { claudeHookService } from '../hook-service'

// A user's own grouping: a blank line and a compact one-line value; their statusLine keeps Orca from adding its own.
const USER_GROUPING =
  '"model": "opus",\n\n  "statusLine": { "type": "command", "command": "bash ~/status.sh" }'
const USER_SETTINGS = `{\n  ${USER_GROUPING}\n}\n`
const USER_HOOK = '/usr/local/bin/notify.sh'

let home = ''
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-claude-settings-text-'))
  homedirMock.mockReturnValue(home)
  // After the shared setup's own beforeEach, which installs a fake environment per test.
  setAppEnvironment({
    getPath: () => join(home, 'userData'),
    getAppPath: () => join(home, 'app'),
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  vi.stubEnv('APPDATA', join(home, 'AppData', 'Roaming'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

it("installs and removes Orca's hooks without rewriting the rest of the user's settings.json", () => {
  const settingsPath = join(home, '.claude', 'settings.json')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(settingsPath, USER_SETTINGS)

  expect(claudeHookService.install().state).toBe('installed')
  const installed = readFileSync(settingsPath, 'utf8')
  // The hooks key lands after the compact line without reflowing it.
  expect(installed).toContain(`${USER_GROUPING},\n  "hooks"`)
  expect(installed).toContain('agent-hooks')

  claudeHookService.remove()
  expect(readFileSync(settingsPath, 'utf8')).toBe(USER_SETTINGS)

  // A user's own hook event that Orca also writes keeps the user's entry through the round trip.
  const withUserHook = USER_SETTINGS.replace(
    '}\n}\n',
    `},\n  "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "${USER_HOOK}" }] }] }\n}\n`
  )
  writeFileSync(settingsPath, withUserHook)
  claudeHookService.install()
  claudeHookService.remove()
  const roundTripped = readFileSync(settingsPath, 'utf8')
  expect(roundTripped).toContain(USER_GROUPING)
  expect(roundTripped).toContain(USER_HOOK)
  expect(roundTripped).not.toContain('agent-hooks')
})
