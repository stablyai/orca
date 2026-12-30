// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../shared/bots/core/bot.test-fixture'
import { publishBots, setBotHostListing } from './bot-catalog-snapshot'
import { emitBotsChangedWindowEvent } from './bots-changed-window-event'
import { useAllBotOthersWorkPaneKeys } from './bot-own-work'

const remote = 'runtime:paired'
let remoteKeys = ['paired-pane']
let title = 'before'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (target: { kind: string }) => ({
    chats: { side: [{ paneKey: 'side-pane', title }] },
    othersWork: {
      member: {
        paneKeys: target.kind === 'local' ? ['local-pane'] : [...remoteKeys],
        chatIds: [],
        workspaces: [],
        dispatchIds: [],
        automationIds: []
      }
    }
  })
}))

// #77438 made group headers redraw on unrelated chats. Reverting #77633 restores that extra render.
it('keeps the exclusion snapshot across chat updates but tracks each host’s own exclusions', async () => {
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId: remote, state: 'live' }
    ],
    updateNeeded: []
  })
  publishBots([makeTestBot()])
  let renders = 0
  const { result, unmount } = renderHook(() => {
    renders += 1
    return useAllBotOthersWorkPaneKeys()
  })
  await act(async () => {})
  const first = result.current
  expect(first).toEqual(new Set(['local-pane', 'paired-pane']))

  renders = 0
  title = 'renamed'
  await act(async () => emitBotsChangedWindowEvent(remote, { kinds: ['chats'], botIds: ['side'] }))
  expect(renders).toBe(0)
  expect(result.current).toBe(first)

  remoteKeys = ['replacement']
  await act(async () =>
    emitBotsChangedWindowEvent(remote, { kinds: ['chats'], botIds: ['member'] })
  )
  expect(result.current).toEqual(new Set(['local-pane', 'replacement']))
  remoteKeys = []
  await act(async () => emitBotsChangedWindowEvent(remote))
  expect(result.current).toEqual(new Set(['local-pane']))
  unmount()
})
