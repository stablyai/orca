import { describe, expect, it } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { resolveNewChatPermissionForSettings } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { botHasTopBanner, resolveBotExternalReachRiskState } from './bot-external-reach-ui-state'

describe('bot external reach renderer risk and top-banner helpers', () => {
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
