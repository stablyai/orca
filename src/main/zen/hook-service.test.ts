import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { ZenHookService } from './hook-service'
import {
  getZenManagedExtensionPath,
  getZenManagedScriptPath,
  ZEN_MANAGED_EXTENSION_MARKER
} from './hook-settings'

let home: string
let zenHome: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-zen-hooks-'))
  zenHome = join(home, 'zenagent')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('ZENAGENT_HOME', zenHome)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

function extensionPath(): string {
  return getZenManagedExtensionPath()
}

function writeExtension(source: string): void {
  mkdirSync(dirname(extensionPath()), { recursive: true })
  writeFileSync(extensionPath(), source)
}

it('installs the managed extension and publishing leaves no temporary behind', () => {
  const status = new ZenHookService().install()

  expect(status.state).toBe('installed')
  expect(readFileSync(extensionPath(), 'utf-8').startsWith(ZEN_MANAGED_EXTENSION_MARKER)).toBe(true)
  expect(existsSync(getZenManagedScriptPath())).toBe(true)
  expect(readdirSync(dirname(extensionPath())).filter((name) => name.endsWith('.tmp'))).toEqual([])
})

it('rewrites an extension it already owns', () => {
  writeExtension(`${ZEN_MANAGED_EXTENSION_MARKER}\n# stale\n`)

  const status = new ZenHookService().install()

  expect(status.state).toBe('installed')
  expect(readFileSync(extensionPath(), 'utf-8')).toContain('def register(api):')
})

it('leaves a hand-written extension and its script alone', () => {
  const authored = 'def register(api):\n    api.add_system_prompt("mine")\n'
  writeExtension(authored)

  const status = new ZenHookService().install()

  expect(status.state).toBe('partial')
  expect(status.managedHooksPresent).toBe(false)
  expect(readFileSync(extensionPath(), 'utf-8')).toBe(authored)
  expect(existsSync(getZenManagedScriptPath())).toBe(false)
})
