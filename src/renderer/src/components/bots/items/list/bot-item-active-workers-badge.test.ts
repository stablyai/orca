import { describe, expect, it } from 'vitest'
import { englishTranslate } from '#shared/i18n/english-translate'
import type { BotItemLinkView, BotItemWorkerState } from '#shared/bots/items/bot-items'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { botItemActiveWorkersBadge, botItemRowLinksEqual } from './bot-item-active-workers-badge'

function workerLink(
  ref: string,
  state: BotItemWorkerState,
  extra: Partial<Extract<BotItemLinkView, { kind: 'dispatch' }>> = {}
): Extract<BotItemLinkView, { kind: 'dispatch' }> {
  return {
    kind: 'dispatch',
    ref,
    latest: null,
    title: `Worker ${ref}`,
    state,
    host: null,
    startedAt: 1_000,
    settledAt: state === 'working' || state === 'unknown' ? null : 2_000,
    report: null,
    pr: null,
    ...extra
  }
}

describe('botItemActiveWorkersBadge', () => {
  it('formats plural label for multiple active linked workers on an open item', () => {
    const item = makeTestBotItem(42, {
      links: [workerLink('d1', 'working'), workerLink('d2', 'working'), workerLink('d3', 'working')]
    })
    expect(botItemActiveWorkersBadge(item, englishTranslate)).toEqual({
      count: 3,
      label: '3 active workers'
    })
  })

  it('formats singular label for one active linked worker on an open item', () => {
    const item = makeTestBotItem(43, {
      links: [workerLink('d1', 'working')]
    })
    expect(botItemActiveWorkersBadge(item, englishTranslate)).toEqual({
      count: 1,
      label: '1 active worker'
    })
  })

  it('updates count as workers finish, fail, pause, or stop and hides at zero', () => {
    const twoActive = makeTestBotItem(42, {
      links: [
        workerLink('d1', 'working'),
        workerLink('d2', 'working'),
        workerLink('d3', 'completed')
      ]
    })
    expect(botItemActiveWorkersBadge(twoActive, englishTranslate)).toEqual({
      count: 2,
      label: '2 active workers'
    })

    const oneActive = makeTestBotItem(42, {
      links: [
        workerLink('d1', 'working'),
        workerLink('d2', 'working', { idle: true }),
        workerLink('d3', 'failed')
      ]
    })
    expect(botItemActiveWorkersBadge(oneActive, englishTranslate)).toEqual({
      count: 1,
      label: '1 active worker'
    })

    const noneActive = makeTestBotItem(42, {
      links: [
        workerLink('d1', 'stopped'),
        workerLink('d2', 'working', { idle: true }),
        workerLink('d3', 'completed')
      ]
    })
    expect(botItemActiveWorkersBadge(noneActive, englishTranslate)).toBeNull()
  })

  it('deduplicates superseded/retried chains and duplicate links', () => {
    const item = makeTestBotItem(42, {
      links: [
        workerLink('d1', 'failed', { latest: 'd2' }),
        workerLink('d2', 'working', { latest: null }),
        workerLink('d2', 'working', { latest: null })
      ]
    })
    expect(botItemActiveWorkersBadge(item, englishTranslate)).toEqual({
      count: 1,
      label: '1 active worker'
    })
  })

  it('returns null for closed items, unknown worker state, or offline host', () => {
    const workingLinks = [workerLink('d1', 'working')]
    expect(
      botItemActiveWorkersBadge(
        makeTestBotItem(42, { status: 'done', links: workingLinks }),
        englishTranslate
      )
    ).toBeNull()
    expect(
      botItemActiveWorkersBadge(
        makeTestBotItem(43, { status: 'canceled', links: workingLinks }),
        englishTranslate
      )
    ).toBeNull()
    expect(
      botItemActiveWorkersBadge(
        makeTestBotItem(44, { links: [workerLink('d1', 'unknown')] }),
        englishTranslate
      )
    ).toBeNull()
    expect(
      botItemActiveWorkersBadge(makeTestBotItem(45, { links: workingLinks }), englishTranslate, {
        offline: true
      })
    ).toBeNull()
  })
})

describe('botItemRowLinksEqual', () => {
  it('detects active worker count changes even when item version and updatedAt are unchanged', () => {
    const now = 10_000
    const before = makeTestBotItem(42, {
      status: 'working',
      version: 3,
      updatedAt: 5_000,
      links: [workerLink('d1', 'working'), workerLink('d2', 'working')]
    })
    const sameCount = makeTestBotItem(42, {
      status: 'working',
      version: 3,
      updatedAt: 5_000,
      links: [workerLink('d1', 'working'), workerLink('d2', 'working')]
    })
    const workerPaused = makeTestBotItem(42, {
      status: 'working',
      version: 3,
      updatedAt: 5_000,
      links: [workerLink('d1', 'working'), workerLink('d2', 'working', { idle: true })]
    })
    const workerFinished = makeTestBotItem(42, {
      status: 'working',
      version: 3,
      updatedAt: 5_000,
      links: [workerLink('d1', 'completed'), workerLink('d2', 'completed')]
    })

    expect(botItemRowLinksEqual(before, sameCount, now)).toBe(true)
    expect(botItemRowLinksEqual(before, workerPaused, now)).toBe(false)
    expect(botItemRowLinksEqual(before, workerFinished, now)).toBe(false)
  })
})
