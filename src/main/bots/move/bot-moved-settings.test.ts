import { describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { settingsHere } from './bot-moved-settings'

const receipt = (sessionId: string, replaced: string | null) => ({
  sessionId,
  replaced,
  context: 'provider-boundary-op',
  replacedRoot: 'source-root',
  stage: 4
})

const sentWith = (replaced: string | null): Partial<Bot> => ({
  chatSessionId: 'new-home',
  homeHandoffs: { someone: receipt('new-home', replaced) }
})

describe('moving a bot translates its Home handoff receipts', () => {
  it('remaps the chats that moved and keeps the boundary operation id as it is', () => {
    const moved = settingsHere(
      sentWith('old-home'),
      { 'old-home': 'here-old', 'new-home': 'here-new' },
      { events: 0, last: 0 }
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
      sentWith('cleared-chat'),
      { 'new-home': 'here-new' },
      { events: 0, last: 0 }
    )
    expect(moved.homeHandoffs!.someone).toEqual({
      sessionId: 'here-new',
      replaced: null,
      context: 'provider-boundary-op',
      stage: 4
    })
  })
})
