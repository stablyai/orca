// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'

const callRuntimeResult = vi.hoisted(() => vi.fn())

vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeResult
}))
vi.mock('../../runtime/client/web-runtime-session', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireActiveEnvironmentOrNull: () => ({ id: 'host', createdAt: 1 })
}))

import { resolveAgentPermission } from '#shared/agent-launch/permissions/tui-agent-permission-choice'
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

it('removes agent variables the host also holds and keeps everything else', async () => {
  localStorage.setItem(
    SETTINGS_STORAGE_KEY,
    JSON.stringify({
      ...browserOwned,
      agentCmdOverrides: { codex: 'my-codex' },
      agentDefaultArgs: { codex: '--mine' },
      agentDefaultEnv: {
        codex: { COPIED: 'same', CHANGED: 'mine', ONLY_HERE: 'mine' },
        claude: { COPIED: 'same' },
        goose: { GOOSE_MODE: 'auto' }
      }
    })
  )
  callRuntimeResult.mockResolvedValue({
    settings: {
      agentCmdOverrides: { codex: 'my-codex' },
      agentDefaultArgs: { codex: '--mine' },
      agentDefaultEnv: {
        codex: { COPIED: 'same', CHANGED: 'host' },
        claude: { COPIED: 'same' },
        goose: { GOOSE_MODE: 'auto' }
      }
    }
  })

  const { settings } = createWebSettingsApi()
  const after = await settings.get?.()

  expect(storedSettings().agentDefaultEnv).toEqual(after?.agentDefaultEnv)
  expect(after?.agentDefaultEnv?.codex).toEqual({ CHANGED: 'mine', ONLY_HERE: 'mine' })
  expect(after?.agentDefaultEnv).not.toHaveProperty('claude')
  // Goose kept its permission in a variable: removing that before it becomes a choice would lose it.
  expect(after && resolveAgentPermission('goose', after).choice).toBe('full-access')
  expect(after).toMatchObject({
    sourceControlAi: browserOwned.sourceControlAi,
    agentCmdOverrides: { codex: 'my-codex' },
    agentDefaultArgs: { codex: '--mine' }
  })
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
