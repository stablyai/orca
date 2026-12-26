import { expect, it } from 'vitest'
import { botItemWorkerRow } from '#shared/bots/items/bot-item-link-rows'
import { BotItemSchema } from '#shared/bots/items/bot-item-schema'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { botItemHasLiveWake, isBotItemLive } from '#shared/bots/items/bot-items'
import { BotItemLinkJoin } from './bot-items-link-join'

it('preserves a resting follow-up across the item wire without settling its dispatch', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: linkView receives the batched worker read directly.
  const join = new BotItemLinkJoin({} as never, () => ({ pr: {}, issue: {} }))
  const link = join.linkView(
    { itemUid: 'uid-1', kind: 'dispatch', ref: 'original', addedEvent: 1 },
    {
      worker: {
        dispatchId: 'follow-up',
        taskId: 'task',
        title: 'Check layout',
        agent: null,
        state: 'working',
        turnEnded: true,
        stopped: false,
        startFailed: false,
        host: 'local',
        hostName: null,
        worktreeId: null,
        startedAt: 1,
        settledAt: null
      },
      report: null,
      pr: null
    }
  )
  const item = BotItemSchema.parse(makeTestBotItem(1, { links: [link] }))
  const [worker] = item.links
  expect(isBotItemLive(item)).toBe(false)
  expect(botItemHasLiveWake(item)).toBe(true)
  expect(worker?.kind === 'dispatch' && botItemWorkerRow(worker)).toMatchObject({
    dispatchId: 'follow-up',
    state: 'running',
    idle: true
  })
})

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

it('matches a www.github.com issue link to its cached issue', () => {
  const url = 'https://github.com/StablyAI/Orca/issues/42'
  const join = new BotItemLinkJoin(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: URL links read no worker state.
    {} as never,
    () => ({
      pr: {},
      issue: {
        'stablyai/orca#42': {
          data: {
            number: 42,
            title: 'Fix issue lookup',
            state: 'open',
            url,
            labels: []
          },
          fetchedAt: 1_000
        }
      }
    })
  )

  expect(
    join.linkView(
      {
        itemUid: 'item-1',
        kind: 'url',
        ref: 'https://www.github.com/stablyai/orca/issues/42#issuecomment-1',
        addedEvent: 1
      },
      undefined
    )
  ).toEqual({
    kind: 'url',
    ref: 'https://www.github.com/stablyai/orca/issues/42#issuecomment-1',
    issue: { title: 'Fix issue lookup', state: 'open' }
  })
})
