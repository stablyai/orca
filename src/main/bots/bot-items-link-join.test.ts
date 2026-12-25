import { describe, expect, it } from 'vitest'
import type { PRInfo } from '../../shared/github/pull-requests/pull-request-types'
import { BotItemLinkJoin } from './bot-items-link-join'

function prCacheEntry(url: string, number: number, title = `PR #${number}`) {
  const data: PRInfo = {
    number,
    title,
    url,
    state: 'open',
    checksStatus: 'success',
    reviewDecision: 'APPROVED',
    updatedAt: '2026-12-01T00:00:00Z',
    mergeable: 'MERGEABLE'
  }
  return { data, fetchedAt: 1_000 }
}

function createJoin(pr: Record<string, { data: PRInfo | null; fetchedAt: number }>) {
  return new BotItemLinkJoin(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PR links read no worker state.
    {} as never,
    () => ({ pr, issue: {} })
  )
}

describe('BotItemLinkJoin PR cache lookup', () => {
  it('matches pr links against cached PR URLs case-insensitively', () => {
    const join = createJoin({
      'repo:branch': prCacheEntry('https://github.com/StablyAI/Orca/pull/42', 42, 'Fix parser')
    })

    expect(
      join.linkView(
        { itemUid: 'item-1', kind: 'pr', ref: 'stablyai/orca#42', addedEvent: 1 },
        undefined
      )
    ).toEqual({
      kind: 'pr',
      ref: 'stablyai/orca#42',
      pr: {
        shown: true,
        ref: 'stablyai/orca#42',
        number: 42,
        url: 'https://github.com/StablyAI/Orca/pull/42',
        state: 'open',
        checks: 'success',
        review: 'APPROVED',
        title: 'Fix parser',
        checkedAt: 1_000
      }
    })
  })

  it('matches PR URL links regardless of repository or host casing', () => {
    const join = createJoin({
      'repo:branch': prCacheEntry('https://github.com/stablyai/orca/pull/99', 99, 'Add check')
    })

    expect(
      join.linkView(
        {
          itemUid: 'item-1',
          kind: 'url',
          ref: 'https://GITHUB.COM/StablyAI/Orca/pull/99',
          addedEvent: 1
        },
        undefined
      )
    ).toEqual({
      kind: 'pr',
      ref: 'StablyAI/Orca#99',
      pr: {
        shown: true,
        ref: 'StablyAI/Orca#99',
        number: 99,
        url: 'https://github.com/stablyai/orca/pull/99',
        state: 'open',
        checks: 'success',
        review: 'APPROVED',
        title: 'Add check',
        checkedAt: 1_000
      }
    })
  })

  it('returns null PR state when no cached PR matches', () => {
    const join = createJoin({
      'repo:branch': prCacheEntry('https://github.com/StablyAI/Orca/pull/42', 42)
    })

    expect(
      join.linkView(
        { itemUid: 'item-1', kind: 'pr', ref: 'stablyai/orca#43', addedEvent: 1 },
        undefined
      )
    ).toEqual({
      kind: 'pr',
      ref: 'stablyai/orca#43',
      pr: null
    })
  })
})
