// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../view/live-read/structured-agent-session-reducer'
import {
  createAgentSessionRewindHook,
  type AgentSessionRewindInput,
  type AgentSessionRewindSendOutcome
} from './agent-session-rewind-request'
import { AGENT_SESSION_REWIND_REPLY_TIMEOUT_MS } from './agent-session-rewind-reply-deadline'

// The phone's wiring: no kept guards, one view that moves between chats and hosts.
const useRewind = createAgentSessionRewindHook(
  { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState },
  (notice) => notice
)

const notify = { error: vi.fn(), message: vi.fn() }
const confirm = () => Promise.resolve(true)

function chat(
  sessionId: string,
  send: AgentSessionRewindInput['send'],
  conversationKey?: string
): AgentSessionRewindInput {
  return {
    sessionId,
    ...(conversationKey ? { conversationKey } : {}),
    capturePresentation: () => () => true,
    state: {
      ...EMPTY_STRUCTURED_AGENT_SESSION,
      epoch: 'e1',
      fence: 1,
      status: 'ready',
      items: [
        {
          itemId: 'user-1',
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: { kind: 'message', role: 'user', blocks: [] }
        }
      ]
    },
    support: { supported: true },
    blocked: false,
    send,
    notify
  }
}

const open: PromiseWithResolvers<AgentSessionRewindSendOutcome>[] = []
function reply() {
  const sent = Promise.withResolvers<AgentSessionRewindSendOutcome>()
  open.push(sent)
  return sent
}

const settle = () =>
  act(async () => {
    for (let tick = 0; tick < 5; tick++) {
      await Promise.resolve()
    }
  })

afterEach(async () => {
  // Settled before unmount, so no rewind is left waiting out its reply deadline.
  await act(async () => {
    open.splice(0).forEach((sent) => sent.resolve({ kind: 'dropped' }))
  })
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

it("keeps each chat's rewind hold when one view rewinds two chats in turn", async () => {
  const a = reply()
  const b = reply()
  const chatA = chat('session-a', () => a.promise)
  const chatB = chat('session-b', () => b.promise)
  const view = renderHook((input: AgentSessionRewindInput) => useRewind(input), {
    initialProps: chatA
  })
  void view.result.current.request('user-1', confirm)
  await settle()
  view.rerender(chatB)
  expect(view.result.current.admitsSend()).toBe(true)
  void view.result.current.request('user-1', confirm)
  await settle()
  expect(view.result.current.pending).toBe(true)

  view.rerender(chatA)
  expect(view.result.current.pending).toBe(true)
  expect(view.result.current.admitsSend()).toBe(false)
  await act(async () => {
    a.resolve({ kind: 'not-done', failure: { kind: 'failed' } })
  })
  await settle()
  expect(view.result.current.admitsSend()).toBe(true)
  view.rerender(chatB)
  expect(view.result.current.pending).toBe(true)
  expect(view.result.current.admitsSend()).toBe(false)
})

it('never holds the same session id on another host', async () => {
  const sent = reply()
  const view = renderHook((input: AgentSessionRewindInput) => useRewind(input), {
    initialProps: chat('session', () => sent.promise, 'host-1')
  })
  void view.result.current.request('user-1', confirm)
  await settle()
  expect(view.result.current.admitsSend()).toBe(false)
  view.rerender(chat('session', () => sent.promise, 'host-2'))
  expect(view.result.current.pending).toBe(false)
  expect(view.result.current.admitsSend()).toBe(true)
})

it('lets go of a rewind whose reply never comes, and a late reply changes nothing', async () => {
  vi.useFakeTimers()
  const late = reply()
  const next = reply()
  let send = () => late.promise
  const view = renderHook(() => useRewind(chat('session', () => send())))
  void view.result.current.request('user-1', confirm)
  await settle()
  expect(view.result.current.admitsSend()).toBe(false)
  await act(() => vi.advanceTimersByTimeAsync(AGENT_SESSION_REWIND_REPLY_TIMEOUT_MS))
  expect(view.result.current.pending).toBe(false)
  expect(view.result.current.admitsSend()).toBe(true)
  expect(notify.error).toHaveBeenCalledWith('outcome-unknown')

  send = () => next.promise
  void view.result.current.request('user-1', confirm)
  await settle()
  expect(view.result.current.pending).toBe(true)
  await act(async () => {
    late.resolve({ kind: 'done', value: { itemId: 'user-1', epoch: 'e2' } })
  })
  await settle()
  expect(view.result.current.pending).toBe(true)
  await act(async () => {
    next.resolve({ kind: 'not-done', failure: { kind: 'failed' } })
  })
  await settle()
  expect(view.result.current.admitsSend()).toBe(true)
})

it('never rewinds a group member chat, whose read-only composer could not resend the message', async () => {
  const send = vi.fn(() => reply().promise)
  const view = renderHook((input: AgentSessionRewindInput) => useRewind(input), {
    initialProps: chat('bot-group-member-scout', send)
  })
  expect(view.result.current.surface).toBeUndefined()
  void view.result.current.request('user-1', confirm)
  await settle()
  expect(send).not.toHaveBeenCalled()

  view.rerender(chat('session', send))
  void view.result.current.request('user-1', confirm)
  await settle()
  expect(send).toHaveBeenCalledOnce()
})
