// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'

const callRuntimeResult = vi.hoisted(() => vi.fn())
const callEnvironmentEnvelope = vi.hoisted(() => vi.fn())

vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeResult,
  callEnvironmentEnvelope
}))
vi.mock('../../runtime/client/web-runtime-session', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireActiveEnvironmentOrNull: () => ({ id: 'host', createdAt: 1 })
}))

import { SETTINGS_STORAGE_KEY } from '../web-storage'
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
  callEnvironmentEnvelope.mockReset()
  callEnvironmentEnvelope.mockResolvedValue({ ok: true, result: { settings: hostReply } })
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

it('routes worktreeFolderNamePattern writes to the paired host without keeping them in browser storage', async () => {
  localStorage.setItem(
    SETTINGS_STORAGE_KEY,
    JSON.stringify({ worktreeFolderNamePattern: '{old}-{name}' })
  )
  callEnvironmentEnvelope.mockResolvedValue({
    ok: false,
    error: { code: 'invalid_params', message: 'Unrecognized key: worktreeFolderNamePattern' }
  })

  await expect(
    createWebSettingsApi().settings.set?.({ worktreeFolderNamePattern: '{repo}-{name}' })
  ).rejects.toThrow('Unrecognized key: worktreeFolderNamePattern')

  expect(callEnvironmentEnvelope).toHaveBeenCalledWith(
    'host',
    'settings.update',
    { worktreeFolderNamePattern: '{repo}-{name}' },
    15_000,
    1
  )
  expect(storedSettings().worktreeFolderNamePattern).toBe('{old}-{name}')
})

it('reads worktreeFolderNamePattern from the paired host instead of stale browser storage', async () => {
  localStorage.setItem(
    SETTINGS_STORAGE_KEY,
    JSON.stringify({ worktreeFolderNamePattern: '{browser}-{name}' })
  )
  callRuntimeResult.mockResolvedValue({
    settings: { ...hostReply, worktreeFolderNamePattern: '{host}-{name}' }
  })

  const loaded = await createWebSettingsApi().settings.get?.()
  expect(loaded?.worktreeFolderNamePattern).toBe('{host}-{name}')

  // Older host omitting the key must not expose a stale browser value or persist a fallback.
  localStorage.setItem(
    SETTINGS_STORAGE_KEY,
    JSON.stringify({ worktreeFolderNamePattern: '{browser}-{name}' })
  )
  callRuntimeResult.mockResolvedValue({ settings: hostReply })

  const fromOlderHost = await createWebSettingsApi().settings.get?.()
  expect(fromOlderHost?.worktreeFolderNamePattern).toBe('{name}{salt}')
})

it('returns the host-confirmed worktreeFolderNamePattern when a paired write succeeds', async () => {
  callEnvironmentEnvelope.mockResolvedValue({
    ok: true,
    result: { settings: { ...hostReply, worktreeFolderNamePattern: '{repo}-{name}' } }
  })

  const updated = await createWebSettingsApi().settings.set?.({
    worktreeFolderNamePattern: '{repo}-{name}'
  })

  expect(updated?.worktreeFolderNamePattern).toBe('{repo}-{name}')
  expect(callEnvironmentEnvelope).toHaveBeenCalledWith(
    'host',
    'settings.update',
    { worktreeFolderNamePattern: '{repo}-{name}' },
    15_000,
    1
  )
})
