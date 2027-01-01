// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { NativeChatToolCallBlock } from '#shared/native-chat/native-chat-types'
import type { NativeChatLiveTail } from '#shared/native-chat/tools/native-chat-live-step'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { useNativeChatLiveStep } from './native-chat-transcript-tail-row'

const TAB = { tabId: 'unified-1', worktreeId: 'wt-1' }
const CALL: NativeChatToolCallBlock = {
  type: 'tool-call',
  name: 'Bash',
  input: { command: 'ls' },
  callId: 'c1',
  state: 'completed'
}
const SOURCE = { transcriptKey: 'transcript-1', liveTurnKey: 'turn-1', heldUp: false }

function setTabs(ids: readonly string[]): void {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
      [TAB.worktreeId]: ids.map((id) => ({ id }) as Tab)
    }
  })
}

const inTab = ({ children }: { children: ReactNode }) =>
  createElement(NativeChatViewTabContext, { value: TAB }, children)

beforeEach(() => setTabs([TAB.tabId]))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  releaseNativeChatViewTabs([TAB.tabId])
})

it('a quiet step remounted with the same key keeps the time it began at', () => {
  // Why: parking a hidden chat tab unmounts its view; the thinking timer must not restart at 0.
  const now = vi.spyOn(Date, 'now').mockReturnValue(50_000)
  const tail: NativeChatLiveTail = {
    kind: 'quiet',
    afterTool: true,
    call: CALL,
    id: 'call-row',
    thoughts: []
  }
  const first = renderHook(() => useNativeChatLiveStep(tail, SOURCE), { wrapper: inTab })
  expect(first.result.current.startedAt).toBe(50_000)
  first.unmount()
  now.mockReturnValue(90_000)
  const again = renderHook(() => useNativeChatLiveStep(tail, SOURCE), { wrapper: inTab })
  expect(again.result.current.startedAt).toBe(50_000)
})

it('a pause entered while the chat was unmounted starts at the host tool end, not at remount', () => {
  // Why: a tool finishing into a quiet pause while hidden must count from the tool's end on the host clock.
  const now = vi.spyOn(Date, 'now').mockReturnValue(100_000)
  const running: NativeChatLiveTail = {
    kind: 'running',
    id: 'c1',
    call: { ...CALL, state: 'running' },
    agentId: null
  }
  const first = renderHook(
    () => useNativeChatLiveStep(running, { ...SOURCE, hostClockOffsetMs: -1_000 }),
    { wrapper: inTab }
  )
  first.unmount()
  now.mockReturnValue(140_000)
  const quiet: NativeChatLiveTail = {
    kind: 'quiet',
    afterTool: true,
    call: CALL,
    id: 'call-row',
    startedAt: 96_000,
    thoughts: []
  }
  const again = renderHook(
    () => useNativeChatLiveStep(quiet, { ...SOURCE, hostClockOffsetMs: -1_000 }),
    { wrapper: inTab }
  )
  expect(again.result.current.startedAt).toBe(95_000)
  expect(again.result.current.pause?.startedAt).toBe(95_000)
})
