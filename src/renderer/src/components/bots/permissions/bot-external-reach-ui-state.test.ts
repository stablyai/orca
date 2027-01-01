import { describe, expect, it } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { resolveNewChatPermissionForSettings } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  botHasTopBanner,
  resolveBotExternalReachRiskState,
  sessionPermissionModeFromSnapshot,
  sessionSafeApprovalModeFromSnapshot
} from './bot-external-reach-ui-state'

describe('bot external reach renderer risk and top-banner helpers', () => {
  it('uses activeValue and own reportedValue for header risk and derives session repair mode from displayed choices', () => {
    const askBot = makeTestBot({ agent: 'claude', permissionMode: 'ask', google: true })

    // Pending mode change: currentValue is ask, but activeValue is still full-access.
    expect(
      sessionPermissionModeFromSnapshot([
        {
          id: 'permissionMode',
          label: 'Permissions',
          category: 'mode',
          transport: 'agent-session',
          valueSource: 'dispatched',
          activeValue: 'full-access',
          settable: true,
          kind: { type: 'select', currentValue: 'ask', choices: [] }
        }
      ])
    ).toBe('full-access')

    // Delegated own mode reporting full-access must flag as risky.
    const ownFullAccess = sessionPermissionModeFromSnapshot([
      {
        id: 'permissionMode',
        label: 'Permissions',
        category: 'mode',
        transport: 'agent-session',
        valueSource: 'applied',
        settable: true,
        kind: {
          type: 'select',
          currentValue: 'own',
          reportedValue: 'full-access',
          choices: []
        }
      }
    ])
    expect(ownFullAccess).toBe('full-access')
    expect(
      resolveBotExternalReachRiskState({
        bot: askBot,
        defaultPermission: { status: 'ready', choice: 'ask' },
        sessionPermissionMode: ownFullAccess
      }).isRisky
    ).toBe(true)

    // Custom ACP side chat offering only accept-edits + full-access narrows to accept-edits (not ask).
    expect(
      sessionSafeApprovalModeFromSnapshot(
        [
          {
            id: 'permissionMode',
            label: 'Permissions',
            category: 'mode',
            transport: 'agent-session',
            valueSource: 'applied',
            settable: true,
            kind: {
              type: 'select',
              currentValue: 'full-access',
              choices: [
                { value: 'accept-edits', label: 'Accept edits' },
                { value: 'full-access', label: 'Full access' }
              ]
            }
          }
        ],
        'ask'
      )
    ).toBe('accept-edits')

    // Side chat offering only full-access has no safe approval mode to switch into.
    expect(
      sessionSafeApprovalModeFromSnapshot(
        [
          {
            id: 'permissionMode',
            label: 'Permissions',
            category: 'mode',
            transport: 'agent-session',
            valueSource: 'applied',
            settable: true,
            kind: {
              type: 'select',
              currentValue: 'full-access',
              choices: [{ value: 'full-access', label: 'Full access' }]
            }
          }
        ],
        'ask'
      )
    ).toBeNull()
  })

  it('uses the displayed chat session permission for the header risk pill while keeping bot resolution for Settings', () => {
    const askBot = makeTestBot({ agent: 'claude', permissionMode: 'ask', google: true })
    const sessionMode = sessionPermissionModeFromSnapshot([
      {
        id: 'permissionMode',
        label: 'Permissions',
        category: 'mode',
        transport: 'agent-session',
        valueSource: 'applied',
        settable: true,
        kind: { type: 'select', currentValue: 'full-access', choices: [] }
      }
    ])
    expect(sessionMode).toBe('full-access')

    // Header pill reflects the active chat's Full access even though the bot record is pinned to Ask.
    const headerRisk = resolveBotExternalReachRiskState({
      bot: askBot,
      defaultPermission: { status: 'ready', choice: 'ask' },
      sessionPermissionMode: sessionMode
    })
    expect(headerRisk.effectiveMode).toBe('full-access')
    expect(headerRisk.isRisky).toBe(true)

    // Bot Settings (no sessionPermissionMode) still resolves from the bot record.
    const settingsRisk = resolveBotExternalReachRiskState({
      bot: askBot,
      defaultPermission: { status: 'ready', choice: 'ask' }
    })
    expect(settingsRisk.effectiveMode).toBe('ask')
    expect(settingsRisk.isRisky).toBe(false)

    // While an auto-downgrade Home/group sync is still pending, Bot Settings and other chats still warn.
    const pendingSyncBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'ask',
      google: true,
      pendingAutoDowngradePermissionSync: true
    })
    expect(
      resolveBotExternalReachRiskState({
        bot: pendingSyncBot,
        defaultPermission: { status: 'ready', choice: 'ask' },
        sessionPermissionMode: 'ask'
      })
    ).toMatchObject({
      isRisky: true,
      isExternalFullAccess: false,
      pendingPermissionSync: true
    })
    expect(
      resolveBotExternalReachRiskState({
        bot: pendingSyncBot,
        defaultPermission: { status: 'ready', choice: 'ask' }
      })
    ).toMatchObject({
      isRisky: true,
      isExternalFullAccess: false,
      pendingPermissionSync: true
    })

    // Even after the last external-reach source is removed (clearing the downgrade notice),
    // the sync-specific pending warning stays visible until pendingAutoDowngradePermissionSync clears.
    const disconnectedPendingBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'ask',
      google: false,
      pendingAutoDowngradePermissionSync: true
    })
    const disconnectedHeader = resolveBotExternalReachRiskState({
      bot: disconnectedPendingBot,
      defaultPermission: { status: 'ready', choice: 'ask' },
      sessionPermissionMode: 'ask'
    })
    expect(disconnectedHeader.reach.hasExternalReach).toBe(false)
    expect(disconnectedHeader.isExternalFullAccess).toBe(false)
    expect(disconnectedHeader.pendingPermissionSync).toBe(true)
    expect(disconnectedHeader.isRisky).toBe(true)
    expect(
      resolveBotExternalReachRiskState({
        bot: disconnectedPendingBot,
        defaultPermission: { status: 'ready', choice: 'ask' }
      })
    ).toMatchObject({
      isRisky: true,
      isExternalFullAccess: false,
      pendingPermissionSync: true
    })

    // Once pending sync finishes on a bot with no external reach, all warnings clear.
    const disconnectedSyncedBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'ask',
      google: false
    })
    expect(
      resolveBotExternalReachRiskState({
        bot: disconnectedSyncedBot,
        defaultPermission: { status: 'ready', choice: 'ask' }
      })
    ).toMatchObject({
      isRisky: false,
      isExternalFullAccess: false,
      pendingPermissionSync: false
    })
  })

  it('flags unpinned custom ACP bots inheriting Full access when host declared modes are provided', () => {
    const { permissionMode: _unpinned, ...customBot } = makeTestBot({
      agent: 'custom-acp',
      google: true
    })
    const hostSettings = { agentPermissionDefault: 'full-access' as const }
    const declaredModes = ['ask', 'full-access'] as const

    // Without declared modes or customAcpAgents, resolver cannot know custom agent modes;
    // passing the host's declared modes resolves Full access so header pill and Settings warning appear.
    const defaultPermission = resolveNewChatPermissionForSettings(
      customBot.agent,
      hostSettings,
      declaredModes
    )
    expect(defaultPermission?.choice).toBe('full-access')

    const risk = resolveBotExternalReachRiskState({
      bot: customBot,
      defaultPermission: defaultPermission
        ? { status: 'ready', ...defaultPermission }
        : { status: 'unknown' },
      declaredModes
    })
    expect(risk.effectiveMode).toBe('full-access')
    expect(risk.isRisky).toBe(true)
    expect(risk.safeMode).toBe('ask')
  })

  it('enables multi-host tab banner selection for unpaused owner bots with an auto-downgrade notice', () => {
    const plain = makeTestBot({ paused: false })
    const paused = makeTestBot({ paused: true })
    const withNotice = makeTestBot({
      paused: false,
      externalReachAutoDowngradeNotice: {
        at: 100,
        previousMode: 'full-access',
        reason: 'connector'
      }
    })
    const teammateWithNotice = makeTestBot({
      paused: false,
      shareViewer: { accountId: 'acct-1', ownerName: 'Owner', teammates: [] },
      externalReachAutoDowngradeNotice: {
        at: 100,
        previousMode: 'full-access',
        reason: 'connector'
      }
    })

    expect(botHasTopBanner(null)).toBe(false)
    expect(botHasTopBanner(plain)).toBe(false)
    expect(botHasTopBanner(paused)).toBe(true)
    expect(botHasTopBanner(withNotice)).toBe(true)
    expect(botHasTopBanner(teammateWithNotice)).toBe(false)
  })
})
