import { expect, it } from 'vitest'
import { BotItemLinkJoin } from './bot-items-link-join'

it('matches a pr link to its cached PR when the repository casing differs', () => {
  const url = 'https://github.com/StablyAI/Orca/pull/42'
  const join = new BotItemLinkJoin(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PR links read no worker state.
    {} as never,
    () => ({
      pr: {
        'repo:branch': {
          data: {
            number: 42,
            title: 'Fix parser',
            url,
            state: 'open',
            checksStatus: 'success',
            updatedAt: '2026-12-01T00:00:00Z',
            mergeable: 'MERGEABLE'
          },
          fetchedAt: 1_000
        }
      },
      issue: {}
    })
  )

  expect(
    join.linkView(
      { itemUid: 'item-1', kind: 'pr', ref: 'stablyai/orca#42', addedEvent: 1 },
      undefined
    )
  ).toMatchObject({
    kind: 'pr',
    ref: 'stablyai/orca#42',
    pr: { shown: true, url, state: 'open', title: 'Fix parser' }
  })
})
