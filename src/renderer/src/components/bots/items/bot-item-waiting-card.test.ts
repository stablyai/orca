import { describe, expect, it } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItemLinkView } from '../../../../../shared/bots/items/bot-items'
import { botItemWaitingCard } from './bot-item-waiting-card'

const now = Date.UTC(2026, 11, 8, 4)
const wakeAt = Date.UTC(2026, 11, 8, 4, 24)
const t = (_key: string, fallback: string, values?: Record<string, unknown>): string =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values?.[key] ?? ''))
const formatTime = (at: number): string => new Date(at).toISOString().slice(11, 16)
const link = {
  kind: 'automation',
  ref: 'wait',
  name: 'Usage check',
  active: true
} satisfies BotItemLinkView

function waitingItem(links: BotItemLinkView[], note?: string): ReturnType<typeof makeTestBotItem> {
  return makeTestBotItem(748, {
    status: 'waiting',
    links,
    wait: note ? { text: note, at: now - 60_000 } : null
  })
}

describe('botItemWaitingCard', () => {
  const eventLink = {
    ...link,
    on: [{ source: 'github', event: 'ci_finished' }],
    wakesAt: wakeAt
  }

  it('labels an event and drops the deadline once it has passed', () => {
    const item = waitingItem([eventLink], 'Checks are running.')
    expect(botItemWaitingCard(item, now, t, formatTime)).toEqual({
      heading: 'Waiting on CI checks · until 04:24',
      note: 'Checks are running.'
    })
    expect(botItemWaitingCard(item, wakeAt + 1, t, formatTime)).toEqual({
      heading: 'Waiting on CI checks',
      note: 'Checks are running.'
    })
  })

  it('labels a reminder and omits the note when it repeats the heading', () => {
    const item = waitingItem([{ ...link, wakesAt: wakeAt }], 'waiting on reminder!')
    expect(botItemWaitingCard(item, now, t, formatTime)).toEqual({
      heading: 'Waiting on reminder · 04:24',
      note: null
    })
    expect(botItemWaitingCard(item, wakeAt, t, formatTime)).toEqual({
      heading: 'Waiting on reminder',
      note: null
    })
  })

  it('shows the next future wake when an overdue link is still active', () => {
    const item = waitingItem([
      { ...eventLink, wakesAt: now - 1 },
      { ...link, ref: 'reminder', wakesAt: wakeAt }
    ])
    expect(botItemWaitingCard(item, now, t, formatTime)).toEqual({
      heading: 'Waiting on reminder · 04:24',
      note: null
    })
  })

  it('uses the automation name from an older host and skips an unlinked row', () => {
    expect(botItemWaitingCard(waitingItem([link]), now, t, formatTime)).toEqual({
      heading: 'Waiting on Usage check',
      note: null
    })
    expect(botItemWaitingCard(waitingItem([], 'Asked by email.'), now, t, formatTime)).toBeNull()
  })

  it('labels a Slack reaction wait as a reaction', () => {
    const item = waitingItem([{ ...link, on: [{ source: 'slack', event: 'reaction' }] }])
    expect(botItemWaitingCard(item, now, t, formatTime)).toEqual({
      heading: 'Waiting on Slack reaction',
      note: null
    })
  })
})
