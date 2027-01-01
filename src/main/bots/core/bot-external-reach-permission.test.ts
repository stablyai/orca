import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { resolveBotPermissionMode } from '../bot-permission-mode'
import { BotController } from './bot-controller'
import { makeTestBot } from './bot.test-fixture'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'

function createHarness(
  initialBot: Bot,
  agentPermissionDefault: 'full-access' | 'ask' = 'full-access',
  extraSettings: Partial<Pick<GlobalSettings, 'customAcpAgents'>> = {}
) {
  let saved = initialBot
  let hasExternalAutomations = false
  let imessageConnected = false
  const permissionChanged = vi.fn()
  const store = partialRuntimeStore({
    getSettings: () => ({ agentPermissionDefault, ...extraSettings }),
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
    store,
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

  it('keeps pre-existing Full-access bots unchanged in resolveBotPermissionMode while clamping automation overrides to the bot setting', () => {
    const legacyBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'full-access',
      google: true
    })
    const askBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'ask',
      google: true
    })
    const settings = { agentPermissionDefault: 'full-access' as const }

    // Pre-existing Full-access bot (allowExternalFullAccess undefined) is not silently downgraded on event runs.
    expect(resolveBotPermissionMode(settings, legacyBot)).toBe('full-access')
    expect(resolveBotPermissionMode(settings, legacyBot, { explicitPermissionMode: 'ask' })).toBe(
      'ask'
    )

    // Ask bot clamps any wider saved automation permission mode down to ask.
    expect(resolveBotPermissionMode(settings, askBot)).toBe('ask')
    expect(
      resolveBotPermissionMode(settings, askBot, { explicitPermissionMode: 'full-access' })
    ).toBe('ask')
  })

  it('auto-downgrades custom ACP bots with declared Ask and Full access modes in create, update, and syncExternalReach', async () => {
    const customAcp: CustomAcpAgentConfig = {
      id: 'my-acp',
      name: 'My ACP',
      command: 'my-acp',
      args: [],
      permissionModes: { ask: 'ask', 'full-access': 'yolo' }
    }
    const { permissionMode: _unpinned, ...unpinnedCustom } = makeTestBot({
      id: 'bot-1',
      agent: 'my-acp'
    })
    const h1 = createHarness(unpinnedCustom, 'full-access', { customAcpAgents: [customAcp] })
    const afterGoogle = await h1.controller.update('bot-1', { google: true })
    expect(afterGoogle.permissionMode).toBe('ask')
    expect(afterGoogle.externalReachAutoDowngradeNotice?.reason).toBe('connector')

    const pinnedCustom = makeTestBot({
      id: 'bot-1',
      agent: 'my-acp',
      permissionMode: 'full-access'
    })
    const h2 = createHarness(pinnedCustom, 'ask', { customAcpAgents: [customAcp] })
    h2.setExternalAutomations(true)
    const afterAutomation = await h2.controller.syncExternalReach('bot-1', {
      gained: 'automation'
    })
    expect(afterAutomation?.permissionMode).toBe('ask')
    expect(afterAutomation?.externalReachAutoDowngradeNotice?.reason).toBe('automation')

    // Newly created custom ACP bot stays unpinned while private via makeBot, then downgrades on attach.
    const savedBots: Bot[] = []
    const botsGroup = {
      id: 'pg-bots',
      name: 'Bots',
      parentPath: '/nonexistent-bots-root',
      parentGroupId: null,
      createdFrom: 'manual' as const,
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 1,
      updatedAt: 1
    }
    const createStore = partialRuntimeStore({
      getSettings: () => ({ agentPermissionDefault: 'full-access', customAcpAgents: [customAcp] }),
      getBots: () => savedBots,
      getBotsIncludingPending: () => savedBots,
      saveBot: (...bots: Bot[]) => {
        for (const bot of bots) {
          const idx = savedBots.findIndex((entry) => entry.id === bot.id)
          if (idx !== -1) {
            savedBots[idx] = bot
          } else {
            savedBots.push(bot)
          }
        }
      },
      removeBot: () => false,
      getProjectGroups: () => [botsGroup],
      createProjectGroup: () => botsGroup,
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: () => null,
      flushPendingOrThrowAsync: async () => {}
    })
    const createController = new BotController({
      getStore: () => createStore,
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: async ({ name, folderPath, projectGroupId }) => ({
        id: 'fw-new',
        name,
        folderPath,
        projectGroupId,
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1,
        createdAt: 1,
        updatedAt: 1
      }),
      deleteFolderWorkspace: vi.fn(),
      deleteBotAutomations: vi.fn(),
      botsRoot: () => '/nonexistent-bots-root',
      slackIconsRoot: () => '/nonexistent-slack-icons',
      shareRolesFile: () => '/nonexistent-share-roles.json',
      filesystem: {
        ...localBotHomeFilesystem,
        reserveDirectory: async () => true,
        makeDirectory: async () => {},
        writeText: async () => true,
        readText: async () => null,
        fileMissing: async () => true
      }
    })
    const createdCustom = await createController.create({
      name: 'Custom External Bot',
      agent: 'my-acp'
    })
    expect(createdCustom.permissionMode).toBeUndefined()
    const attachedCustom = await createController.update(createdCustom.id, { google: true })
    expect(attachedCustom.permissionMode).toBe('ask')
    expect(attachedCustom.externalReachAutoDowngradeNotice?.reason).toBe('connector')
  })

  it('still downgrades when two external sources attach while an earlier controller operation holds the queue, without downgrading legacy external bots', async () => {
    const base = makeTestBot({ id: 'bot-1', agent: 'codex', permissionMode: 'full-access' })
    const h = createHarness(base, 'full-access')

    // Hold the controller queue with an unrelated update that yields before finishing.
    const gate = Promise.withResolvers<void>()
    let savedCopy = base
    const queuedController = new BotController({
      getStore: () =>
        partialRuntimeStore({
          getSettings: () => ({ agentPermissionDefault: 'full-access' }),
          getBots: () => [savedCopy],
          getBotsIncludingPending: () => [savedCopy],
          saveBot: (...bots: Bot[]) => {
            const next = bots.find((entry) => entry.id === savedCopy.id)
            if (next) {
              savedCopy = next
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
        }),
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: vi.fn(),
      deleteFolderWorkspace: vi.fn(),
      deleteBotAutomations: vi.fn(),
      botPermissionChanged: h.permissionChanged,
      externalReachContext: () => ({
        hasExternalAutomations: autoActive,
        imessageConnected: imessageActive
      }),
      botsRoot: () => '/nonexistent-bots-root',
      slackIconsRoot: () => '/nonexistent-slack-icons',
      shareRolesFile: () => '/nonexistent-share-roles.json',
      filesystem: {
        ...localBotHomeFilesystem,
        readText: async () => {
          await gate.promise
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
      }
    })
    let autoActive = false
    let imessageActive = false

    const blocker = queuedController.update('bot-1', { name: 'Renamed' })
    autoActive = true
    const sync1 = queuedController.syncExternalReach('bot-1', { gained: 'automation' })
    imessageActive = true
    const sync2 = queuedController.syncExternalReach('bot-1', { gained: 'connector' })
    gate.resolve()
    await Promise.all([blocker, sync1, sync2])

    expect(savedCopy.permissionMode).toBe('ask')
    expect(savedCopy.externalReachAutoDowngradeNotice).toBeDefined()

    // Control: a legacy bot that already had an external automation before startup is NOT downgraded when iMessage connects.
    const legacy = makeTestBot({ id: 'bot-legacy', agent: 'codex', permissionMode: 'full-access' })
    const hLegacy = createHarness(legacy, 'full-access')
    hLegacy.setExternalAutomations(true)
    hLegacy.setIMessageConnected(true)
    const afterIMessage = await hLegacy.controller.syncExternalReach('bot-legacy', {
      gained: 'connector'
    })
    expect(afterIMessage?.permissionMode).toBe('full-access')
  })
})
