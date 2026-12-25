// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { emitBotsChangedWindowEvent } from './bots-changed-window-event'
import { readBotDiscord, useBotDiscord } from './bot-discord-state'
import type { ConnectorDiscordState } from '../../../shared/connector-bot-discord-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'

type Reply = { ok: true; value: ConnectorDiscordState } | { ok: false; error: string }

type PendingAsk = { hostId: ExecutionHostId; resolve: (reply: Reply) => void }

const pending = vi.hoisted((): PendingAsk[] => [])
vi.mock('./bot-connector-host-calls', () => ({
  botDiscordCalls: (hostId: ExecutionHostId) => ({
    state: () => new Promise<Reply>((resolve) => pending.push({ hostId, resolve }))
  })
}))

const hostA = 'runtime:host-a' as const
const hostB = 'runtime:host-b' as const

function ready(userId: string): Extract<Reply, { ok: true }> {
  return {
    ok: true,
    value: {
      allowed: true,
      canInstall: true,
      accounts: [{ userId, username: userId, displayName: userId }],
      defaultBotId: null,
      guilds: []
    }
  }
}

async function answer(index: number, reply: Reply): Promise<void> {
  await act(async () => pending[index].resolve(reply))
}

it('refreshes each host through loading, sign-out and sign-in without publishing older answers', async () => {
  const a = renderHook(() => useBotDiscord(hostA))
  const b = renderHook(() => useBotDiscord(hostB))
  expect(pending.map(({ hostId }) => hostId)).toEqual([hostA, hostB])

  // A notice must refresh A even before its first answer and leave B alone.
  act(() => emitBotsChangedWindowEvent(hostA, { kinds: ['settings'] }))
  expect(pending.map(({ hostId }) => hostId)).toEqual([hostA, hostB, hostA])
  await answer(2, { ok: false, error: 'signed_out' })
  await answer(0, ready('old-a'))
  expect(a.result.current).toEqual({ status: 'failed', error: 'signed_out' })
  expect(b.result.current).toEqual({ status: 'loading' })

  await answer(1, ready('b'))
  act(() => emitBotsChangedWindowEvent(hostA, { kinds: ['settings'] }))
  expect(pending.map(({ hostId }) => hostId)).toEqual([hostA, hostB, hostA, hostA])
  await answer(3, ready('new-a'))
  expect(a.result.current).toEqual({ status: 'ready', discord: ready('new-a').value })
  expect(readBotDiscord(hostB)).toEqual({ status: 'ready', discord: ready('b').value })
  act(() => emitBotsChangedWindowEvent(hostA, { kinds: ['settings'] }))
  await answer(4, { ok: false, error: 'signed_out' })
  expect(a.result.current).toEqual({ status: 'failed', error: 'signed_out' })
  expect(readBotDiscord(hostB)).toEqual({ status: 'ready', discord: ready('b').value })
  act(() => emitBotsChangedWindowEvent(hostA, { kinds: ['settings'] }))
  await answer(5, ready('reconnected-a'))
  expect(a.result.current).toEqual({ status: 'ready', discord: ready('reconnected-a').value })
  a.unmount()
  b.unmount()
})
