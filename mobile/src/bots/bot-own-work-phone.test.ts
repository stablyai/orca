// The phone counts only its reader's own work: Home rows of other people's chats and workers leave
// its line, a worker's change re-reads whose work is whose, and a failed re-read keeps the last answer.
import { expect, it } from 'vitest'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { botsChangeScopeOf } from '../worktree/execution-hosts/host-worktree-refresh'
import { homeBotOwnWorkQuery } from '../home/bots/home-bot-own-work-query'
import { mobileBotRowLine } from './mobile-bot-row-line'
import { hostConnectionEpoch } from '../query/host-status-query'
import type { HostQueryTarget } from '../query/host-query-key'

// The host list's own target and input (host-list-queries), whose module loads React Native.
const HOST_LIST_TARGET: HostQueryTarget = { exec: 'local' }
const NO_HOST_LIST_INPUT = {}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a translator returning each fallback with its count, all the line's text reads.
const t = ((_key: string, fallback: string, values?: Record<string, unknown>) =>
  fallback.replace('{{count}}', String(values?.count ?? ''))) as Parameters<
  typeof mobileBotRowLine
>[3]

it('leaves another person’s working chat in the Home out of the row’s line', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a host row with the fields the line reads.
  const hers = {
    paneKey: 'pane-hers',
    state: 'working',
    updatedAt: 1
  } as unknown as RuntimeWorktreeAgentRow
  const bot = {
    paused: false,
    line: { chatSessionId: null, links: [], waits: [] }
  }
  expect(mobileBotRowLine(bot, [hers], 2, t)).toEqual({ kind: 'workingElsewhere', count: 1 })
  const othersWork = {
    chatIds: ['hers'],
    paneKeys: ['pane-hers'],
    dispatchIds: [],
    workspaces: [],
    automationIds: []
  }
  expect(mobileBotRowLine({ ...bot, othersWork }, [hers], 2, t)).toBeNull()
})

it('re-reads whose work is whose on a worker-only change, without the thread links', () => {
  expect(botsChangeScopeOf({ type: 'botsChanged', kinds: ['workers'] })).toBe('host-own-work')
  expect(botsChangeScopeOf({ type: 'botsChanged', kinds: ['chats'] })).toBe('host-threads')
  expect(botsChangeScopeOf({ type: 'botsChanged', kinds: ['status'] })).toBe('host')
  expect(
    homeBotOwnWorkQuery.signal?.matches?.(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a botsChanged event with only the field the matcher reads.
      { type: 'botsChanged', kinds: ['workers'] } as never,
      HOST_LIST_TARGET
    )
  ).toBe(true)
})

it('keeps the last answer on the same connection when a re-read fails', async () => {
  const client = createFakeRpcClient()
  const previous = { chats: {}, othersWork: {}, epoch: hostConnectionEpoch(client) }
  const read = homeBotOwnWorkQuery.fetch!(client, HOST_LIST_TARGET, NO_HOST_LIST_INPUT, previous, {
    live: false,
    previousFromStore: false,
    hostId: 'host-1'
  })
  client.requests[0]?.reject(new Error('lost'))
  expect(await read).toBe(previous)
})
