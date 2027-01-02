import { describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { settingsHere } from './bot-moved-settings'

const receipt = (sessionId: string, replaced: string | null) => ({
  sessionId,
  replaced,
  context: 'provider-boundary-op',
  stage: 4
})

describe('moving a bot translates its Home handoff receipts', () => {
  it('remaps the chats that moved and keeps the boundary operation id as it is', () => {
    const moved = settingsHere(
      {
        chatSessionId: 'new-home',
        homeHandoffs: { someone: receipt('new-home', 'old-home') }
      } as Partial<Bot>,
      { 'old-home': 'here-old', 'new-home': 'here-new' },
      0
    )
    expect(moved.homeHandoffs!.someone).toEqual({
      sessionId: 'here-new',
      replaced: 'here-old',
      context: 'provider-boundary-op',
      stage: 4
    })
  })

  it('keeps a receipt whose replaced chat stayed behind, with null instead of an unmapped id', () => {
    const moved = settingsHere(
      {
        chatSessionId: 'new-home',
        homeHandoffs: { someone: receipt('new-home', 'cleared-chat') }
      } as Partial<Bot>,
      { 'new-home': 'here-new' },
      0
    )
    expect(moved.homeHandoffs!.someone).toEqual({
      sessionId: 'here-new',
      replaced: null,
      context: 'provider-boundary-op',
      stage: 4
    })
  })
})
