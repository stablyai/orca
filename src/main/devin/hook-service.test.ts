import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DevinHookService } from './hook-service'
import {
  DEVIN_EVENTS,
  getDevinManagedCommand,
  getDevinManagedScriptPath,
  getDevinWindowsPowerShellCommand
} from './hook-settings'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async (original) => ({
  ...(await original<typeof NodeOs>()),
  homedir: homedirMock
}))

let dir: string
const platform = process.platform

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'devin-hook-service-'))
  homedirMock.mockReturnValue(dir)
  vi.stubEnv('APPDATA', dir)
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
})

afterEach(() => {
  vi.unstubAllEnvs()
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  rmSync(dir, { recursive: true, force: true })
})

function writeConfig(hookExtra: Record<string, string> = {}): void {
  const command = getDevinManagedCommand(getDevinManagedScriptPath())
  const hooks = Object.fromEntries(
    DEVIN_EVENTS.map((event) => [
      event.eventName,
      [{ hooks: [{ type: 'command', command, timeout: 10, ...hookExtra }] }]
    ])
  )
  const configDir = join(dir, 'devin')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ read_config_from: false, hooks }))
}

it('keeps outdated command-only entries visible to uninstall while reporting them not installed', () => {
  writeConfig()

  const status = new DevinHookService().getStatus()

  expect(status.state).toBe('not_installed')
  expect(status.managedHooksPresent).toBe(true)
})

it('reports entries carrying the current powershell field as installed', () => {
  writeConfig({
    powershell: getDevinWindowsPowerShellCommand(getDevinManagedScriptPath())
  })

  const status = new DevinHookService().getStatus()

  expect(status.state).toBe('installed')
  expect(status.managedHooksPresent).toBe(true)
})
