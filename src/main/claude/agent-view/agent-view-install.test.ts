import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { parse } from 'jsonc-parser'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { listClaudeProfileHomesAsync } from '../../claude-accounts/profiles/claude-profile-homes'
import {
  readClaudeThemeOwnership,
  withClaudeThemeOwnership
} from '../theme-sync/claude-code-theme-ownership'
import { syncClaudeCodeThemeConfigDirs } from '../theme-sync/claude-code-theme-sync'
import { reconcileClaudeAgentViewConfig } from './agent-view-config'
import { claudeAgentViewChord } from './agent-view-keybindings'
import {
  installClaudeAgentView,
  refreshClaudeAgentView,
  removeClaudeAgentView
} from './agent-view-install'
import { ClaudeAgentViewService } from './agent-view-service'
import { forgetClaudeAgentViewMarkers } from './agent-view-uninstall'

let testHome: string | undefined
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => testHome ?? actual.homedir() }
})

const roots: string[] = []
afterEach(() => {
  testHome = undefined
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it('preserves JSONC comments and trailing commas through install and removal', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-agent-view-'))
  roots.push(root)
  const path = join(root, 'keybindings.json')
  const original = `{
    // My keybindings
    "bindings": [{ "context": "Chat", "bindings": {
      // This user binding must survive
      "Alt+Control+G": "command:user-command",
    } }],
  }`
  writeFileSync(path, original)
  installClaudeAgentView(join(root, 'settings.json'))
  const installed = readFileSync(path, 'utf8')
  expect(installed).toContain('// My keybindings')
  expect(installed).toContain('// This user binding must survive')
  expect(claudeAgentViewChord(installed)).toBe('ctrl+alt+h')
  installClaudeAgentView(join(root, 'settings.json'))
  expect(readFileSync(path, 'utf8')).toBe(installed)
  removeClaudeAgentView(join(root, 'settings.json'))
  const removed = readFileSync(path, 'utf8')
  expect(removed).toContain('// This user binding must survive')
  expect(parse(removed).bindings[0].bindings['Alt+Control+G']).toBe('command:user-command')
  expect(claudeAgentViewChord(removed)).toBeUndefined()
})

it('never overwrites an unowned skill and removes only its own installation', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-agent-view-'))
  roots.push(root)
  const folder = join(root, 'skills', 'orca-agent-view')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), 'user-owned')
  installClaudeAgentView(join(root, 'settings.json'))
  removeClaudeAgentView(join(root, 'settings.json'))
  expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe('user-owned')
  rmSync(folder, { recursive: true })
  writeFileSync(
    join(root, 'keybindings.json'),
    JSON.stringify({ bindings: [{ context: 'Chat', bindings: { 'ctrl+a': 'user:action' } }] })
  )
  installClaudeAgentView(join(root, 'settings.json'))
  removeClaudeAgentView(join(root, 'settings.json'))
  expect(JSON.parse(readFileSync(join(root, 'keybindings.json'), 'utf8')).bindings).toEqual([
    { context: 'Chat', bindings: { 'ctrl+a': 'user:action' } }
  ])
})

it('removes only its recorded binding across reinstalls, preserving other contexts and chords', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-agent-view-'))
  roots.push(root)
  const settings = join(root, 'settings.json')
  const path = join(root, 'keybindings.json')
  installClaudeAgentView(settings)
  const config = JSON.parse(readFileSync(path, 'utf8'))
  const userBindings = [
    { context: 'Global', bindings: { 'ctrl+alt+g': 'command:orca-agent-view' } },
    { context: 'Chat', bindings: { 'ctrl+x': 'command:orca-agent-view' } }
  ]
  config.bindings.push(...userBindings)
  writeFileSync(path, JSON.stringify(config))
  installClaudeAgentView(settings)
  removeClaudeAgentView(settings)
  expect(JSON.parse(readFileSync(path, 'utf8')).bindings).toEqual([...userBindings])
})

it('retires Orca binding from minified and BOM-prefixed keybindings without corrupting user bindings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-agent-view-'))
  roots.push(root)
  const settings = join(root, 'settings.json')
  const bindings = join(root, 'keybindings.json')
  const seedLegacy = (): void => {
    const legacy = join(root, 'skills', 'orca-agent-view')
    mkdirSync(join(legacy, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(legacy, '.claude-plugin', 'orca-managed.json'),
      JSON.stringify({
        owner: 'stablyai/orca/claude-agent-view',
        binding: { context: 'Chat', chord: 'ctrl+alt+g' }
      })
    )
  }

  // Minified user block followed by Orca's appended block (last array element).
  seedLegacy()
  writeFileSync(
    bindings,
    '{"bindings":[{"context":"Chat","bindings":{"ctrl+a":"user:action"}},{"context":"Chat","bindings":{"ctrl+alt+g":"command:orca-agent-view"}}]}'
  )
  await refreshClaudeAgentView(settings)
  const minifiedRetired = readFileSync(bindings, 'utf8')
  expect(minifiedRetired).toBe(
    '{"bindings":[{"context":"Chat","bindings":{"ctrl+a":"user:action"}}]}'
  )
  expect(JSON.parse(minifiedRetired)).toEqual({
    bindings: [{ context: 'Chat', bindings: { 'ctrl+a': 'user:action' } }]
  })

  // Same-chord reversed pair: Orca's block precedes a user block that binds the same chord.
  seedLegacy()
  writeFileSync(
    bindings,
    '{"bindings":[{"context":"Chat","bindings":{"ctrl+alt+g":"command:orca-agent-view"}},{"context":"Chat","bindings":{"ctrl+alt+g":"user:action"}}]}'
  )
  await refreshClaudeAgentView(settings)
  const reversedRetired = readFileSync(bindings, 'utf8')
  expect(reversedRetired).toBe(
    '{"bindings":[{"context":"Chat","bindings":{"ctrl+alt+g":"user:action"}}]}'
  )
  expect(JSON.parse(reversedRetired)).toEqual({
    bindings: [{ context: 'Chat', bindings: { 'ctrl+alt+g': 'user:action' } }]
  })

  // Shared block with a trailing comma and UTF-8 BOM + minified retirement.
  seedLegacy()
  const bom = String.fromCharCode(0xfeff)
  writeFileSync(
    bindings,
    `${bom}{"bindings":[{"context":"Chat","extra":true,"bindings":{"ctrl+alt+g":"command:orca-agent-view",}}]}`
  )
  await refreshClaudeAgentView(settings)
  const sharedRetired = readFileSync(bindings, 'utf8')
  expect(sharedRetired).toBe(`${bom}{"bindings":[{"context":"Chat","extra":true,"bindings":{}}]}`)
  expect(JSON.parse(sharedRetired.slice(1))).toEqual({
    bindings: [{ context: 'Chat', extra: true, bindings: {} }]
  })

  // Line comment ended by a bare CR before the separator after the first removed block.
  seedLegacy()
  writeFileSync(
    bindings,
    '{"bindings":[{"context":"Chat","bindings":{"ctrl+alt+g":"command:orca-agent-view"}} // keep\r,{"context":"Chat","bindings":{"ctrl+a":"user"}}]}'
  )
  await refreshClaudeAgentView(settings)
  const bareCrRetired = readFileSync(bindings, 'utf8')
  expect(bareCrRetired).toBe(
    '{"bindings":[// keep\r{"context":"Chat","bindings":{"ctrl+a":"user"}}]}'
  )
  expect(parse(bareCrRetired)).toEqual({
    bindings: [{ context: 'Chat', bindings: { 'ctrl+a': 'user' } }]
  })
})

it('never recreates a removed account home across Agent View off/on while keeping external, sign-in and uninstall', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-agent-view-removed-'))
  roots.push(root)
  testHome = join(root, 'home')
  const userData = join(root, 'userData')
  const removed = join(userData, 'claude-profiles', 'removed', 'home')
  const orphan = join(userData, 'claude-profiles', 'orphan', 'home')
  const external = join(root, 'external-claude')
  const provisional = join(userData, 'claude-profiles', 'signin', 'home')
  for (const dir of [testHome, removed, orphan, external]) {
    mkdirSync(dir, { recursive: true })
  }
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    getCliLauncherPath: () => null,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const service = new ClaudeAgentViewService(userData, {
    reconcileConfig: reconcileClaudeAgentViewConfig,
    ensurePlugin: async () => join(userData, 'plugin'),
    listProfiles: listClaudeProfileHomesAsync,
    loginEnv: async () => ({ CLAUDE_CONFIG_DIR: external }),
    claudeOnPath: async () => true
  })
  const settings = (claudeSubagentNavigationEnabled: boolean) => ({
    claudeSubagentNavigationEnabled,
    agentStatusHooksEnabled: true,
    disabledTuiAgents: []
  })

  await service.reconcile(settings(true), true)
  expect(existsSync(join(removed, 'orca-agent-view.json'))).toBe(true)
  expect(existsSync(join(orphan, 'orca-agent-view.json'))).toBe(true)

  rmSync(join(userData, 'claude-profiles', 'removed'), { recursive: true, force: true })
  await service.reconcile(settings(false))
  expect(existsSync(removed)).toBe(false)
  await service.reconcile(settings(true), true)
  expect(existsSync(removed)).toBe(false)
  expect(claudeAgentViewChord(readFileSync(join(external, 'keybindings.json'), 'utf8'))).toBe(
    'ctrl+alt+g'
  )

  // Controls: sign-in in progress still gets setup (including a path skipped while missing); uninstall still cleans an existing old folder.
  mkdirSync(provisional, { recursive: true })
  await service.prepareProfile(provisional)
  expect(existsSync(join(provisional, 'orca-agent-view.json'))).toBe(true)
  mkdirSync(removed, { recursive: true })
  await service.prepareProfile(removed)
  expect(existsSync(join(removed, 'orca-agent-view.json'))).toBe(true)
  await forgetClaudeAgentViewMarkers()
  expect(existsSync(join(orphan, 'orca-agent-view.json'))).toBe(false)
})

it('does not install Agent View before Claude CLI admission after a failed disable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-agent-view-admission-'))
  roots.push(root)
  testHome = join(root, 'home')
  const userData = join(root, 'userData')
  const home = join(userData, 'claude-profiles', 'acct', 'home')
  const external = join(root, 'external-claude')
  for (const dir of [testHome, home, join(external, 'orca-agent-view.json')]) {
    mkdirSync(dir, { recursive: true })
  }
  const service = new ClaudeAgentViewService(userData, {
    reconcileConfig: reconcileClaudeAgentViewConfig,
    ensurePlugin: async () => join(userData, 'plugin'),
    listProfiles: listClaudeProfileHomesAsync,
    loginEnv: async () => ({ CLAUDE_CONFIG_DIR: external }),
    claudeOnPath: async () => false
  })
  await service.reconcile({
    claudeSubagentNavigationEnabled: false,
    agentStatusHooksEnabled: true,
    disabledTuiAgents: []
  })
  await Promise.all([
    service.prepareProfile(home),
    service.reconcile(
      {
        claudeSubagentNavigationEnabled: true,
        agentStatusHooksEnabled: true,
        disabledTuiAgents: []
      },
      true
    )
  ])
  expect(existsSync(join(home, 'keybindings.json'))).toBe(false)
  expect(existsSync(join(home, 'orca-agent-view.json'))).toBe(false)
})

it('keeps a working account across a transient empty listing while creating new external folders', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-agent-view-empty-listing-'))
  roots.push(root)
  testHome = join(root, 'home')
  const userData = join(root, 'userData')
  const working = join(userData, 'claude-profiles', 'working', 'home')
  const newExternal = join(root, 'new-external-claude')
  for (const dir of [testHome, working]) {
    mkdirSync(dir, { recursive: true })
  }
  let emptyOnce = false
  const service = new ClaudeAgentViewService(userData, {
    reconcileConfig: reconcileClaudeAgentViewConfig,
    ensurePlugin: async () => join(userData, 'plugin'),
    listProfiles: async (dataRoot) => {
      if (emptyOnce) {
        emptyOnce = false
        return []
      }
      return listClaudeProfileHomesAsync(dataRoot)
    },
    loginEnv: async () => ({ CLAUDE_CONFIG_DIR: newExternal }),
    claudeOnPath: async () => true
  })
  const settings = (claudeSubagentNavigationEnabled: boolean) => ({
    claudeSubagentNavigationEnabled,
    agentStatusHooksEnabled: true,
    disabledTuiAgents: []
  })

  await service.reconcile(settings(false))
  emptyOnce = true
  await service.reconcile(settings(true), true)
  expect(existsSync(join(working, 'orca-agent-view.json'))).toBe(true)
  expect(claudeAgentViewChord(readFileSync(join(working, 'keybindings.json'), 'utf8'))).toBe(
    'ctrl+alt+g'
  )
  expect(existsSync(join(newExternal, 'orca-agent-view.json'))).toBe(true)
})

it('does not recreate an account home removed after listing and before writing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-agent-view-raced-'))
  roots.push(root)
  testHome = join(root, 'home')
  const userData = join(root, 'userData')
  const working = join(userData, 'claude-profiles', 'working', 'home')
  const raced = join(userData, 'claude-profiles', 'raced', 'home')
  const external = join(root, 'external-claude')
  for (const dir of [testHome, working, raced, external]) {
    mkdirSync(dir, { recursive: true })
  }
  const service = new ClaudeAgentViewService(userData, {
    reconcileConfig: reconcileClaudeAgentViewConfig,
    ensurePlugin: async () => join(userData, 'plugin'),
    listProfiles: async (dataRoot) => {
      const homes = await listClaudeProfileHomesAsync(dataRoot)
      rmSync(join(userData, 'claude-profiles', 'raced'), { recursive: true, force: true })
      return homes
    },
    loginEnv: async () => ({ CLAUDE_CONFIG_DIR: external }),
    claudeOnPath: async () => true
  })

  await service.reconcile(
    {
      claudeSubagentNavigationEnabled: true,
      agentStatusHooksEnabled: true,
      disabledTuiAgents: []
    },
    true
  )
  expect(existsSync(raced)).toBe(false)
  expect(existsSync(join(working, 'orca-agent-view.json'))).toBe(true)
})

it('clears theme ownership without recreating a removed account home while restoring existing external folders', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-theme-removed-'))
  roots.push(root)
  testHome = join(root, 'home')
  const userData = join(root, 'userData')
  const externalHome = join(root, 'external-theme')
  for (const dir of [testHome, userData, externalHome]) {
    mkdirSync(dir, { recursive: true })
  }
  const removedHome = join(userData, 'claude-profiles', 'removed', 'home')
  for (const dir of [removedHome, externalHome]) {
    await withClaudeThemeOwnership(dir, ({ save }) =>
      save({ owner: userData, previousTheme: null })
    )
  }

  await syncClaudeCodeThemeConfigDirs({ enabled: false, terminalBase: 'dark' }, userData)

  expect(existsSync(removedHome)).toBe(false)
  const remaining = await readClaudeThemeOwnership()
  expect(remaining?.has(removedHome)).toBe(false)
  expect(existsSync(join(externalHome, 'themes', 'orca.json'))).toBe(true)
})

it('keeps theme ownership pending when an unavailable external folder cannot be written yet', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-theme-external-retry-'))
  roots.push(root)
  testHome = join(root, 'home')
  const userData = join(root, 'userData')
  for (const dir of [testHome, userData]) {
    mkdirSync(dir, { recursive: true })
  }
  const blocker = join(root, 'blocker')
  const externalHome = join(blocker, 'claude')
  writeFileSync(blocker, 'not-a-dir')
  await withClaudeThemeOwnership(externalHome, ({ save }) =>
    save({ owner: userData, previousTheme: null })
  )

  const first = await syncClaudeCodeThemeConfigDirs(
    { enabled: false, terminalBase: 'dark' },
    userData
  )
  expect(first.restorePending).toBe(true)
  expect((await readClaudeThemeOwnership())?.has(externalHome)).toBe(true)

  rmSync(blocker)
  mkdirSync(externalHome, { recursive: true })
  writeFileSync(join(externalHome, 'settings.json'), JSON.stringify({ theme: 'custom:orca' }))

  const second = await syncClaudeCodeThemeConfigDirs(
    { enabled: false, terminalBase: 'dark' },
    userData
  )
  expect(second.restorePending).toBe(false)
  expect(JSON.parse(readFileSync(join(externalHome, 'settings.json'), 'utf8'))).toEqual({})
  expect((await readClaudeThemeOwnership())?.has(externalHome)).toBe(false)
})
