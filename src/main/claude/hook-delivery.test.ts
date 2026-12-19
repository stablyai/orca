import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { claudeHookService } from './hook-service'
import { canAttachClaudeHookPlugin, claudeHookPluginSettled } from './hooks/claude-hook-plugin'

// The user's own formatting and hooks; their statusLine keeps Orca from adding its own.
const USER_SETTINGS = `{
  "model": "opus",
  "statusLine": { "type": "command", "command": "bash ~/status.sh" },
  "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "/usr/local/bin/notify.sh" }] }] }
}
`

let home = ''
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-claude-hook-delivery-'))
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

// Both live means every PreToolUse/PermissionRequest decision runs twice.
it("runs Orca's Claude hooks from exactly one of settings.json and the pane plugin", async () => {
  const configDir = join(home, '.claude')
  const settingsPath = join(configDir, 'settings.json')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(settingsPath, USER_SETTINGS)

  for (const settingsHooks of [false, true, false]) {
    expect(claudeHookService.install({ settingsHooks }).state).not.toBe('error')
    await claudeHookPluginSettled()

    expect(await canAttachClaudeHookPlugin(join(home, 'userData'), configDir)).toBe(!settingsHooks)
    expect(claudeHookService.getStatus({ settingsHooks }).state).toBe('installed')
    const settings = readFileSync(settingsPath, 'utf8')
    expect(settings).toContain('/usr/local/bin/notify.sh')
    expect(settings.includes('agent-hooks')).toBe(settingsHooks)
  }

  // Leaving settings.json for the plugin hands back the user's file, not a reformatted copy with an empty hooks key.
  writeFileSync(settingsPath, USER_SETTINGS.replace(/,\n {2}"hooks".*\n/, '\n'))
  const untouched = readFileSync(settingsPath, 'utf8')
  claudeHookService.install({ settingsHooks: false })
  expect(readFileSync(settingsPath, 'utf8')).toBe(untouched)
})
