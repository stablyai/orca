import { describe, expect, it } from 'vitest'
import { buildTelegramDiagnosticsBundle, maskTelegramBotId } from './telegram-diagnostics'

describe('telegram-diagnostics', () => {
  it('redacts bot tokens, chat IDs, sender handles, and never includes secrets or message bodies', () => {
    const fakeToken = ['777001', `TEST_ONLY_diag_${'z'.repeat(22)}`].join(':')
    const bundle = buildTelegramDiagnosticsBundle({
      telegramBotId: '777001',
      credential: {
        telegramBotId: '777001',
        botToken: fakeToken,
        botUsername: 'scout_a8f29c10fe_bot',
        botName: 'Scout',
        botId: 'bot-scout',
        ownerUserId: '500199999',
        ownerName: 'Maya Lin',
        ownerUsername: 'mayalin',
        canReadAllGroupMessages: false,
        canJoinGroups: true,
        hasTopicsEnabled: false,
        hasTopicSidebar: false,
        updatedAt: '2026-01-01T00:00:00.000Z'
      },
      poller: {
        pollState: 'conflict',
        lastError: `Conflict on https://api.telegram.org/bot${fakeToken}/getUpdates chat -10099887766 @mayalin`,
        transitions: [
          {
            at: '2026-01-01T00:00:01.000Z',
            from: 'connecting',
            to: 'conflict',
            reason: `token=${fakeToken} chat=-10099887766 @mayalin`
          }
        ],
        apiErrors: [
          {
            at: '2026-01-01T00:00:01.000Z',
            method: 'getUpdates',
            httpStatus: 409,
            errorCode: 409,
            kind: 'conflict'
          }
        ]
      }
    })

    const json = JSON.stringify(bundle)
    expect(maskTelegramBotId('777001')).toBe('***001')
    expect(bundle.maskedBotId).toBe('***001')
    expect(bundle.hasTopicsEnabled).toBe(false)
    expect(bundle.hasTopicSidebar).toBe(false)
    expect(bundle.pollingConflict).toBe(true)
    expect(json).not.toContain('scout_a8f29c10fe_bot')
    expect(json).not.toContain(fakeToken)
    expect(json).not.toContain('TEST_ONLY_diag')
    expect(json).not.toContain('500199999')
    expect(json).not.toContain('Maya Lin')
    expect(json).not.toContain('@mayalin')
    expect(json).not.toContain('-10099887766')
  })
})
