// #70350: changing one chat preview rebuilt every tab and republished unchanged summaries.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { mobileStructuredSessionStatusFeed } from '../native-chat/agent-session/mobile-structured-session-status-feed'
import type { MobileSessionTab } from './mobile-session-tabs'
import {
  useMobileSessionTabSummaries,
  useMobileSessionTabSummaryChannel,
  usePublishTabSummaries
} from './use-mobile-session-tab-summaries'

it('publishes only changed chat presentations and reuses every other tab', ({ onTestFinished }) => {
  let emit!: (frame: unknown) => void
  const client: RpcClient = {
    subscribe: (_, __, onFrame) => {
      emit = onFrame
      return () => {}
    },
    sendRequest: vi.fn(),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  }
  onTestFinished(mobileStructuredSessionStatusFeed(client).subscribe(() => {}))
  const note = { sessionId: 'one', conversationName: null, forkedFrom: null }
  emit({ type: 'snapshot', sessions: [], conversationNames: [note] })
  const active: MobileSessionTab = {
    type: 'agent-session',
    id: 'a',
    sessionId: 'one',
    agent: 'claude',
    title: 'Claude Chat',
    isActive: true
  }
  const terminals = Array.from({ length: 300 }, (_, i) => ({
    handle: String(i),
    title: 'Terminal',
    isActive: false
  }))
  const visibleTabs: MobileSessionTab[] = [
    active,
    ...terminals.map(({ handle, title }) => ({
      type: 'terminal' as const,
      id: handle,
      terminal: handle,
      title,
      isActive: false
    }))
  ]
  const controller = {
    visibleTabs,
    terminals,
    client,
    activeSessionTab: active,
    activeSessionTabId: active.id
  }
  let channel!: ReturnType<typeof useMobileSessionTabSummaryChannel>
  function Harness({ pick }: { pick: string | null }) {
    channel = useMobileSessionTabSummaryChannel()
    usePublishTabSummaries(channel, useMobileSessionTabSummaries(controller, null, 0, pick))
    return null
  }
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(createElement(Harness, { pick: null }))
  })
  onTestFinished(() => {
    act(() => renderer.unmount())
  })
  const base = channel.get()
  const publish = vi.fn()
  onTestFinished(channel.subscribe(publish))
  function expectChange(agentId: string, title: string) {
    expect(publish).toHaveBeenCalledTimes(1)
    publish.mockClear()
    const rows = channel.get()
    expect(rows[0]).toMatchObject({ agentId, title })
    expect(rows).toHaveLength(base.length)
    expect(rows.every((row, i) => i === 0 || row === base[i])).toBe(true)
  }
  const pick = (agent: string | null) =>
    act(() => renderer.update(createElement(Harness, { pick: agent })))
  pick('codex')
  expectChange('codex', 'Codex Chat')
  const before = channel.get()
  act(() =>
    emit({
      type: 'snapshot',
      sessions: [],
      conversationNames: [{ ...note, namingError: { message: 'Failed', failedAt: 1 } }]
    })
  )
  expect(publish).not.toHaveBeenCalled()
  expect(channel.get()).toBe(before)
  act(() =>
    emit({
      type: 'snapshot',
      sessions: [],
      conversationNames: [
        { ...note, conversationName: 'Claude Chat', conversationNameSource: 'user' }
      ]
    })
  )
  expectChange('codex', 'Claude Chat')
  pick(null)
  expectChange('claude', 'Claude Chat')
  expect(channel.get()).toBe(base)
  pick('codex')
  expectChange('codex', 'Claude Chat')
})
