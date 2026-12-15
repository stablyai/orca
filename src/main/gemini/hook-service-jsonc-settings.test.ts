import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (original) => {
  const os = await original<typeof Os>()
  return { ...os, homedir: () => home.dir, default: { ...os, homedir: () => home.dir } }
})

import {
  MANAGED_AGENT_HOOK_INSTALLERS,
  MANAGED_AGENT_HOOK_REMOVERS
} from '../agent-hooks/installation/managed-agent-hook-registry'

const COMMENT = '// Gemini CLI reads this file as JSONC.'

function registryEntry<T extends readonly [string, unknown]>(entries: readonly T[]): T[1] {
  const entry = entries.find(([agent]) => agent === 'gemini')
  if (!entry) {
    throw new Error('gemini is not registered')
  }
  return entry[1]
}

const settingsPath = (): string => join(home.dir, '.gemini', 'settings.json')
const install = () => registryEntry(MANAGED_AGENT_HOOK_INSTALLERS)()
const remove = () => registryEntry(MANAGED_AGENT_HOOK_REMOVERS)()

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'gemini-jsonc-settings-'))
  mkdirSync(join(home.dir, '.gemini'))
})

afterEach(() => {
  rmSync(home.dir, { recursive: true, force: true })
})

describe.each([
  ['a commented', `{\n  ${COMMENT}\n  "theme": "Default"\n}\n`],
  ['a plain', '{\n  "theme": "Default"\n}\n']
])('managed Gemini hooks with %s settings.json', (_name, settings) => {
  it('installs, keeping the user settings ahead of the hooks', async () => {
    writeFileSync(settingsPath(), settings)

    expect(await install()).toMatchObject({ state: 'installed' })

    const text = readFileSync(settingsPath(), 'utf8')
    expect(text.startsWith(settings.slice(0, settings.indexOf('"theme"')))).toBe(true)
    expect(text.indexOf('"theme"')).toBeLessThan(text.indexOf('"hooks"'))
  })

  it('removes the managed hooks and keeps the user settings', async () => {
    writeFileSync(settingsPath(), settings)
    await install()

    expect(remove()).toMatchObject({ state: 'not_installed' })

    const text = readFileSync(settingsPath(), 'utf8')
    expect(text.startsWith(settings.slice(0, settings.indexOf('"theme"')))).toBe(true)
    expect(text).not.toContain('gemini-hook')
  })
})

it('leaves a settings.json that is not valid JSONC untouched', () => {
  const broken = '{\n  "theme": "Default",,\n}\n'
  writeFileSync(settingsPath(), broken)

  expect(install()).toMatchObject({ state: 'error' })
  expect(readFileSync(settingsPath(), 'utf8')).toBe(broken)
})
