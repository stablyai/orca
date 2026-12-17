import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatTelegramCountdown,
  formatTelegramOwnerLabel,
  INITIAL_TELEGRAM_SETUP_STEP,
  reduceTelegramSetupStep,
  startTelegramPairingPollLoop,
  TELEGRAM_COUNTDOWN_THRESHOLD_MS,
  telegramClaimGone,
  telegramTokenConnectLeftover,
  telegramTokenNeedsEdit,
  type TelegramPollLoopResult
} from './telegram-setup-step'

const PAIRING = {
  pairingId: 'pair-1',
  suggestedUsername: 'scout_a8f29c10fe_bot',
  deepLink: 'https://t.me/newbot/OrcaSetupBot/scout_a8f29c10fe_bot?name=Scout',
  expiresAt: 600_000
}

const BOT_STATUS = {
  telegramBotId: '777001',
  botId: 'bot-scout',
  botUsername: 'scout_a8f29c10fe_bot',
  botName: 'Scout',
  ownerTelegramUserId: '5001',
  ownerName: 'Maya Lin',
  ownerUsername: 'mayalin',
  canReadAllGroupMessages: false,
  pollState: 'connected' as const
}

describe('telegram-setup-step', () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  it('transitions cleanly through pairing -> expired -> reset -> webhook_conflict -> connected -> Not you reset', () => {
    const started = reduceTelegramSetupStep(INITIAL_TELEGRAM_SETUP_STEP, {
      type: 'pairing_started',
      pairing: PAIRING
    })
    expect(started).toEqual({ kind: 'qr', pairing: PAIRING, expired: false, error: null })

    const expired = reduceTelegramSetupStep(started, { type: 'expired' })
    expect(expired).toEqual({ kind: 'qr', pairing: PAIRING, expired: true, error: null })

    const conflict = reduceTelegramSetupStep(started, {
      type: 'webhook_conflict',
      pairingId: 'pair-1',
      webhookUrl: 'https://hooks.example.test/tg'
    })
    expect(conflict.kind).toBe('webhook_conflict')

    const connected = reduceTelegramSetupStep(conflict, { type: 'connected', bot: BOT_STATUS })
    expect(connected).toEqual({ kind: 'connected', bot: BOT_STATUS, error: null })

    const reset = reduceTelegramSetupStep(connected, { type: 'reset' })
    expect(reset).toEqual(INITIAL_TELEGRAM_SETUP_STEP)
  })

  it('shows countdown only when remaining time is strictly under 2 minutes', () => {
    expect(formatTelegramCountdown(TELEGRAM_COUNTDOWN_THRESHOLD_MS)).toBeNull()
    expect(formatTelegramCountdown(300_000)).toBeNull()
    expect(formatTelegramCountdown(102_000)).toBe('1:42')
    expect(formatTelegramCountdown(9_100)).toBe('0:10')
    expect(formatTelegramCountdown(0)).toBeNull()
  })

  it('formats owner label as Name (@handle)', () => {
    expect(formatTelegramOwnerLabel({ ownerName: 'Maya Lin', ownerUsername: 'mayalin' })).toBe(
      'Maya Lin (@mayalin)'
    )
    expect(formatTelegramOwnerLabel({ ownerUsername: '@mayalin' })).toBe('@mayalin')
    expect(formatTelegramOwnerLabel({ ownerName: 'Maya Lin' })).toBe('Maya Lin')
  })

  it('waits for an in-flight poll to settle before scheduling the next tick and stops on error or connected', async () => {
    vi.useFakeTimers()
    let resolveSlow!: (r: TelegramPollLoopResult) => void
    const poll = vi.fn<() => Promise<TelegramPollLoopResult>>().mockImplementationOnce(
      () =>
        new Promise<TelegramPollLoopResult>((r) => {
          resolveSlow = r
        })
    )
    const results: TelegramPollLoopResult[] = []
    const stop = startTelegramPairingPollLoop({
      intervalMs: 2_000,
      poll,
      onResult: (r) => results.push(r)
    })

    // First poll fires at 2s; advancing 10s while still in flight MUST NOT fire a second poll.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(poll).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(poll).toHaveBeenCalledTimes(1)

    // Settling with connected stops the loop cleanly.
    resolveSlow({ ok: true, value: { status: 'connected', bot: BOT_STATUS } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(poll).toHaveBeenCalledTimes(1)
    expect(results).toEqual([{ ok: true, value: { status: 'connected', bot: BOT_STATUS } }])
    stop()
  })

  it('still reports a connection that finishes after the loop was stopped, and drops anything else', async () => {
    vi.useFakeTimers()
    for (const [late, reported] of [
      [{ ok: true, value: { status: 'connected', bot: BOT_STATUS } }, 1],
      [{ ok: true, value: { status: 'pending', expiresAt: 5 } }, 0]
    ] as const) {
      let settle!: (r: TelegramPollLoopResult) => void
      const results: TelegramPollLoopResult[] = []
      const stop = startTelegramPairingPollLoop({
        intervalMs: 2_000,
        poll: () =>
          new Promise<TelegramPollLoopResult>((r) => {
            settle = r
          }),
        onResult: (r) => results.push(r)
      })
      await vi.advanceTimersByTimeAsync(2_000)
      stop()
      settle(late)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(results).toHaveLength(reported)
    }
  })
})

describe('pasted token', () => {
  it('asks for an edit only after a rejected token; network errors can be sent again', () => {
    expect(telegramTokenNeedsEdit('unauthorized')).toBe(true)
    expect(telegramTokenNeedsEdit('connect_failed')).toBe(false)
    expect(telegramTokenNeedsEdit('conflict')).toBe(false)
    expect(telegramTokenNeedsEdit(null)).toBe(false)
  })

  it('names the unclaimed bot a connect left behind after its screen closed, and only that one', () => {
    const unclaimed = { ...BOT_STATUS, ownerTelegramUserId: undefined }
    expect(
      telegramTokenConnectLeftover({
        ok: true,
        value: { status: 'pending', bot: unclaimed, code: 'pair 123456' }
      })
    ).toBe('777001')
    expect(
      telegramTokenConnectLeftover({ ok: true, value: { status: 'claimed', bot: BOT_STATUS } })
    ).toBeNull()
    expect(telegramTokenConnectLeftover({ ok: false, error: 'unauthorized' })).toBeNull()
  })

  it('starts over when the bot waiting for its code is gone, but keeps waiting through a dropped call', () => {
    expect(telegramClaimGone({ ok: false, error: 'not_connected' })).toBe(true)
    expect(telegramClaimGone(null)).toBe(false)
    expect(telegramClaimGone({ ok: false, error: 'telegram_off' })).toBe(false)
    expect(telegramClaimGone({ ok: true })).toBe(false)
  })
})
