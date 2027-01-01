import { describe, expect, it } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { resolveNewChatPermissionForSettings } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  botHasTopBanner,
  resolveBotExternalReachRiskState,
  sessionPermissionModeFromSnapshot
} from './bot-external-reach-ui-state'

describe('bot external reach renderer risk and top-banner helpers', () => {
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
