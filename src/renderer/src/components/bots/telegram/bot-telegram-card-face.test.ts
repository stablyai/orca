import { describe, expect, it } from 'vitest'
import type { BotTelegramLink } from '../../../../../shared/bot-types'
import { telegramCardFace } from './bot-telegram-card-face'

const LINK: BotTelegramLink = {
  telegramBotId: '777001',
  botUsername: 'scout_a8f29c10fe_bot',
  botName: 'Scout',
  ownerTelegramUserId: '5001',
  ownerName: 'Maya Lin',
  ownerUsername: 'mayalin'
}

const LIVE_BASE = {
  telegramBotId: '777001',
  botId: 'bot-scout',
  botUsername: 'scout_a8f29c10fe_bot',
  botName: 'Scout',
  ownerTelegramUserId: '5001',
  ownerName: 'Maya Lin',
  ownerUsername: 'mayalin',
  canReadAllGroupMessages: true,
  pollState: 'connected' as const
}

describe('telegramCardFace', () => {
  it('returns connected with no status badge when connected and privacy is off', () => {
    const face = telegramCardFace(LINK, { status: 'ready', telegram: { bots: [LIVE_BASE] } })
    expect(face.kind).toBe('connected')
    expect(face.status).toBeNull()
    expect(face.description).toContain('Maya Lin (@mayalin)')
  })

  it('says a bot connected by token is waiting for its pair code until someone claims it', () => {
    const unclaimed = { ...LIVE_BASE, ownerTelegramUserId: undefined, ownerName: undefined }
    const link = { ...LINK, ownerTelegramUserId: undefined, ownerName: undefined }
    const waiting = telegramCardFace(link, { status: 'ready', telegram: { bots: [unclaimed] } })
    expect(waiting.kind).toBe('unclaimed')
    expect(waiting.status?.label).toBe('Waiting for the pair code')
    const claimed = telegramCardFace(link, { status: 'ready', telegram: { bots: [LIVE_BASE] } })
    expect(claimed.status).toBeNull()
  })

  it('surfaces privacy-on only when canReadAllGroupMessages is false', () => {
    const face = telegramCardFace(LINK, {
      status: 'ready',
      telegram: { bots: [{ ...LIVE_BASE, canReadAllGroupMessages: false }] }
    })
    expect(face.kind).toBe('privacy-on')
    expect(face.status?.tone).toBe('warning')
  })

  it('surfaces conflict and auth_error as attention states', () => {
    const conflict = telegramCardFace(LINK, {
      status: 'ready',
      telegram: { bots: [{ ...LIVE_BASE, pollState: 'conflict' }] }
    })
    expect(conflict.kind).toBe('conflict')
    expect(conflict.status?.tone).toBe('attention')

    const auth = telegramCardFace(LINK, {
      status: 'ready',
      telegram: { bots: [{ ...LIVE_BASE, pollState: 'auth_error' }] }
    })
    expect(auth.kind).toBe('auth-error')
    expect(auth.status?.tone).toBe('attention')
  })

  it('shows Reconnecting… when retrying after connect without flashing during initial connect', () => {
    const connecting = telegramCardFace(LINK, {
      status: 'ready',
      telegram: { bots: [{ ...LIVE_BASE, pollState: 'connecting' }] }
    })
    expect(connecting.kind).toBe('connected')
    expect(connecting.status).toBeNull()

    const reconnecting = telegramCardFace(LINK, {
      status: 'ready',
      telegram: { bots: [{ ...LIVE_BASE, pollState: 'reconnecting' }] }
    })
    expect(reconnecting.kind).toBe('reconnecting')
    expect(reconnecting.status).toEqual({ label: 'Reconnecting…', tone: 'neutral' })

    // An unpaired bot keeps "Waiting for the pair code" / "Finish setup" on top even during a blip.
    const unclaimedBlip = telegramCardFace(
      { ...LINK, ownerTelegramUserId: undefined, ownerName: undefined },
      {
        status: 'ready',
        telegram: {
          bots: [
            {
              ...LIVE_BASE,
              ownerTelegramUserId: undefined,
              ownerName: undefined,
              pollState: 'reconnecting'
            }
          ]
        }
      }
    )
    expect(unclaimedBlip.kind).toBe('unclaimed')
    expect(unclaimedBlip.status?.label).toBe('Waiting for the pair code')
  })

  it('distinguishes startup credential/host failures from off and older-host errors', () => {
    expect(
      telegramCardFace(LINK, { status: 'failed', error: 'credentials_unreadable' })
    ).toMatchObject({
      kind: 'credentials-unreadable',
      status: { label: 'Couldn’t read credentials', tone: 'attention' }
    })

    expect(telegramCardFace(LINK, { status: 'failed', error: 'host_start_failed' })).toMatchObject({
      kind: 'host-start-failed',
      status: { label: 'Failed to start', tone: 'attention' }
    })

    // Older remote hosts sending off or generic failures keep the plain disconnected face.
    expect(telegramCardFace(LINK, { status: 'off' })).toMatchObject({
      kind: 'disconnected',
      status: { label: 'Disconnected', tone: 'attention' }
    })
    expect(telegramCardFace(LINK, { status: 'failed', error: 'failed' })).toMatchObject({
      kind: 'disconnected',
      status: { label: 'Disconnected', tone: 'attention' }
    })
  })
})
