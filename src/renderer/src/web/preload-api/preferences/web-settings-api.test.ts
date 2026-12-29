// @vitest-environment happy-dom
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { KeybindingOverrides } from '#shared/keybindings/types'

const callRuntimeResult = vi.hoisted(() => vi.fn())

vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeResult
}))
vi.mock('../../runtime/client/web-runtime-session', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireActiveEnvironmentOrNull: () => ({ id: 'host', createdAt: 1 })
}))

import { createWebKeybindingsApi } from '../keybindings/web-keybindings-api'
import { KEYBINDINGS_STORAGE_KEY, SETTINGS_STORAGE_KEY } from '../web-storage'
import { createWebSettingsApi } from './web-settings-api'

const browserOwned = {
  sourceControlAi: {
    enabled: false,
    customAgentCommand: 'browser-command',
    modelOverridesByOperation: { commitMessage: { local: { selectedModelByAgent: {} } } }
  },
  agentDefaultEnv: { claude: { BROWSER: '1' } },
  disabledTuiAgents: ['kimi'],
  workspaceCleanupPolicy: { botWorkspaces: { enabled: true } }
}

const hostReply = {
  compactWorktreeCards: true,
  workspaceDir: '/host/workspaces',
  sourceControlAi: { enabled: true },
  agentDefaultEnv: { claude: { HOST: '1' } },
  disabledTuiAgents: [],
  workspaceCleanupPolicy: { idleDays: 3 },
  settingAddedByNewerHost: 'host'
}

const storedSettings = () => JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')

beforeEach(() => {
  localStorage.clear()
  callRuntimeResult.mockReset()
  callRuntimeResult.mockResolvedValue({ settings: hostReply })
})

it('restores search when a browser hides the last active owner of a saved chord', async () => {
  const keybindings = createWebKeybindingsApi()
  const { settings } = createWebSettingsApi()
  localStorage.setItem(
    KEYBINDINGS_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      keybindings: {
        'tab.newAgent.kimi': ['Mod+K'],
        'dashboard.toggle': ['Mod+K'],
        'floatingTerminal.toggle': ['Mod+K']
      }
    })
  )
  const saved = { 'tab.newAgent.kimi': ['Mod+K'], 'dashboard.toggle': ['Mod+K'] }
  expect((await keybindings.get()).overrides).toEqual({ ...saved, 'worktree.palette': [] })
  const published: KeybindingOverrides[] = []
  onTestFinished(keybindings.onChanged(({ overrides }) => published.push(overrides)))

  await settings.set?.({ disabledTuiAgents: ['kimi'] })
  expect(published.at(-1)).toEqual(saved)

  await settings.set?.({ disabledTuiAgents: [] })
  expect(published.at(-1)).toEqual({ ...saved, 'worktree.palette': [] })
})

it('keeps the browser’s own settings when a host answers a settings change', async () => {
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(browserOwned))
  const { settings } = createWebSettingsApi()
  await settings.set?.({ disabledTuiAgents: ['kimi'] })
  const before = storedSettings()
  expect(before.sourceControlAi).toMatchObject(browserOwned.sourceControlAi)

  await settings.set?.({ compactWorktreeCards: true })

  const after = storedSettings()
  for (const key of Object.keys(browserOwned)) {
    expect(after[key]).toEqual(before[key])
  }
  expect(after).toMatchObject({ compactWorktreeCards: true, workspaceDir: '/host/workspaces' })
  expect(after).not.toHaveProperty('settingAddedByNewerHost')
  expect(callRuntimeResult).toHaveBeenCalledOnce()
})

it('does not save fallbacks for settings an older host leaves out of its reply', async () => {
  // Another tab, on a newer host, shares this record.
  const shared = {
    experimentalWorktreeCardV2: true,
    worktreeCardStyleInSettings: false,
    artifactSharingEnabled: true
  }
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(shared))

  await createWebSettingsApi().settings.set?.({ compactWorktreeCards: true })

  expect(storedSettings()).toMatchObject({ ...shared, compactWorktreeCards: true })
})
