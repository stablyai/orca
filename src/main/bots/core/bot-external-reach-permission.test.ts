import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { resolveBotPermissionMode } from '../bot-permission-mode'
import { BotController } from './bot-controller'
import { makeTestBot } from './bot.test-fixture'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'

function createHarness(
  initialBot: Bot,
  agentPermissionDefault: 'full-access' | 'ask' = 'full-access'
) {
  let saved = initialBot
  let hasExternalAutomations = false
  let imessageConnected = false
  const permissionChanged = vi.fn()
  const store = partialRuntimeStore({
    getSettings: () => ({ agentPermissionDefault }),
    getBots: () => [saved],
    getBotsIncludingPending: () => [saved],
    saveBot: (...bots: Bot[]) => {
      const next = bots.find((entry) => entry.id === saved.id)
      if (next) {
        saved = next
      }
    },
    removeBot: () => false,
    getProjectGroups: () => [],
    createProjectGroup: () => {
      throw new Error('unused')
    },
    getFolderWorkspaces: () => [],
    updateFolderWorkspace: () => null,
    flushPendingOrThrowAsync: async () => {}
  })
  const controller = new BotController({
    getStore: () => store,
    notifyBotsWritten: vi.fn(),
    createFolderWorkspace: vi.fn(),
    deleteFolderWorkspace: vi.fn(),
    deleteBotAutomations: vi.fn(),
    botPermissionChanged: permissionChanged,
    externalReachContext: () => ({ hasExternalAutomations, imessageConnected }),
    botsRoot: () => '/nonexistent-bots-root',
    slackIconsRoot: () => '/nonexistent-slack-icons',
    shareRolesFile: () => '/nonexistent-share-roles.json',
    filesystem: {
      ...localBotHomeFilesystem,
      readText: async () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
    }
  })
  return {
    controller,
    permissionChanged,
    bot: () => saved,
    setExternalAutomations: (value: boolean) => {
      hasExternalAutomations = value
    },
    setIMessageConnected: (value: boolean) => {
      imessageConnected = value
    }
  }
}

describe('host BotController external-reach auto-downgrade enforcement', () => {
  it('auto-downgrades on first external connector attach, persists one-time notice, and supports dismiss + explicit opt-in', async () => {
    const { permissionMode: _unpinned, ...base } = makeTestBot({ id: 'bot-1', agent: 'claude' })
    const h = createHarness(base, 'full-access')

    // Attaching Google on a Full-access bot auto-downgrades to ask with one-time notice.
    const connected = await h.controller.update('bot-1', { google: true })
    expect(connected.permissionMode).toBe('ask')
    expect(connected.allowExternalFullAccess).toBeUndefined()
    expect(connected.externalReachAutoDowngradeNotice).toMatchObject({
      previousMode: 'full-access',
      reason: 'connector'
    })
    expect(h.permissionChanged).toHaveBeenCalledTimes(1)

    // Dismissing the notice clears it without altering permissionMode.
    const dismissed = await h.controller.update('bot-1', {
      dismissExternalReachAutoDowngradeNotice: true
    })
    expect(dismissed.permissionMode).toBe('ask')
    expect(dismissed.externalReachAutoDowngradeNotice).toBeUndefined()

    // Explicitly opting back into Full access sets allowExternalFullAccess and survives adding GitHub.
    const optedIn = await h.controller.update('bot-1', { permissionMode: 'full-access' })
    expect(optedIn.permissionMode).toBe('full-access')
    expect(optedIn.allowExternalFullAccess).toBe(true)

    const secondConnector = await h.controller.update('bot-1', { github: {} })
    expect(secondConnector.permissionMode).toBe('full-access')
    expect(secondConnector.allowExternalFullAccess).toBe(true)

    // Removing all connectors resets the opt-in; attaching Slack later auto-downgrades again.
    const stripped = await h.controller.update('bot-1', { google: false, github: null })
    expect(stripped.permissionMode).toBe('full-access')
    expect(stripped.allowExternalFullAccess).toBeUndefined()

    const reattached = await h.controller.update('bot-1', {
      slackApps: [{ appId: 'A1', teamId: 'T1' }]
    })
    expect(reattached.permissionMode).toBe('ask')
    expect(reattached.externalReachAutoDowngradeNotice?.reason).toBe('connector')
  })

  it('auto-downgrades when an external-input automation or iMessage attaches via syncExternalReach', async () => {
    const base = makeTestBot({ id: 'bot-1', agent: 'codex', permissionMode: 'full-access' })
    const h = createHarness(base, 'ask')

    h.setExternalAutomations(true)
    const afterAutomation = await h.controller.syncExternalReach('bot-1', { gained: 'automation' })
    expect(afterAutomation?.permissionMode).toBe('ask')
    expect(afterAutomation?.externalReachAutoDowngradeNotice?.reason).toBe('automation')
    expect(h.permissionChanged).toHaveBeenCalledTimes(1)

    // Opt in, then remove automation -> opt-in clears; connecting iMessage auto-downgrades again.
    await h.controller.update('bot-1', { permissionMode: 'full-access' })
    expect(h.bot().allowExternalFullAccess).toBe(true)

    h.setExternalAutomations(false)
    await h.controller.syncExternalReach('bot-1', {})
    expect(h.bot().allowExternalFullAccess).toBeUndefined()

    h.setIMessageConnected(true)
    const afterIMessage = await h.controller.syncExternalReach('bot-1', { gained: 'connector' })
    expect(afterIMessage?.permissionMode).toBe('ask')
    expect(afterIMessage?.externalReachAutoDowngradeNotice?.reason).toBe('connector')
  })

  it('defaults external-input bot runs to ask in resolveBotPermissionMode unless explicitly overridden', () => {
    const legacyBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'full-access',
      google: true
    })
    const optedInBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'full-access',
      allowExternalFullAccess: true,
      google: true
    })
    const settings = { agentPermissionDefault: 'full-access' as const }

    expect(resolveBotPermissionMode(settings, legacyBot, { externalInput: true })).toBe('ask')
    expect(
      resolveBotPermissionMode(settings, legacyBot, {
        externalInput: true,
        explicitPermissionMode: 'full-access'
      })
    ).toBe('full-access')
    expect(resolveBotPermissionMode(settings, optedInBot, { externalInput: true })).toBe(
      'full-access'
    )
    expect(resolveBotPermissionMode(settings, legacyBot)).toBe('full-access')
  })
})
