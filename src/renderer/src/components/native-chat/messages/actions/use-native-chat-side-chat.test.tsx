// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNativeChatSideChat } from './use-native-chat-side-chat'
import type { NativeChatForkSurface } from './use-native-chat-fork'
import type { NativeChatForkOutcome } from './native-chat-fork-launch'
import { useNativeChatSideChatCommand } from '../../composer/pickers/use-native-chat-side-chat-command'
import { nativeChatComposerSendState } from '../../composer/submit/native-chat-composer-send-state'
import { updateNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '../../drafts/native-chat-draft-scope'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../../pane/ownership/native-chat-view-memory'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { NativeChatSideChat } from './use-native-chat-side-chat'

afterEach(cleanup)

function forkSurface(overrides: Partial<NativeChatForkSurface> = {}): NativeChatForkSurface {
  const surface = {
    support: { kind: 'known', fork: 'checkpoint', inheritedOriginal: false },
    pendingItemId: null,
    request: vi.fn(async () => ({ question: 'sent' as const })),
    contextFloorSequence: 0,
    forkableItemIds: new Set(['reply-1'])
  } satisfies Omit<NativeChatForkSurface, 'rowAction'>
  const merged = { ...surface, ...overrides }
  return { ...merged, rowAction: merged }
}

function renderSideChat(fork: NativeChatForkSurface) {
  const hook = renderHook(({ surface }) => useNativeChatSideChat(surface), {
    initialProps: { surface: fork }
  })
  // The transcript reports the finished reply a side chat forks through.
  act(() => hook.result.current!.reportForkPoint({ kind: 'ready', throughItemId: 'reply-1' }))
  return hook
}

it('says a fork is opening when the question is sent again while its side chat opens', async () => {
  const opening = forkSurface({ pendingItemId: 'reply-1' })
  const { result } = renderSideChat(opening)

  expect(result.current!.notReadyReason).toBe('Forking this chat…')
  await expect(result.current!.open('how to trigger the collapsing?')).resolves.toEqual({
    refused: 'Forking this chat…'
  })
  expect(opening.request).not.toHaveBeenCalled()
})

it('says side chats are not ready only while fork support is still unknown', async () => {
  const unknown = forkSurface({ support: { kind: 'unknown' } })
  const { result } = renderSideChat(unknown)

  await expect(result.current!.open('question')).resolves.toEqual({
    refused: 'Side chats are not ready yet. Try again in a moment.'
  })
})

it('opens a side chat through the newest finished reply', async () => {
  const ready = forkSurface()
  const { result } = renderSideChat(ready)

  expect(result.current!.notReadyReason).toBeNull()
  await expect(result.current!.open('question')).resolves.toEqual({ started: true })
  expect(ready.request).toHaveBeenCalledWith('reply-1', { question: 'question' })
})

function writeDraft(text: string): void {
  updateNativeChatComposerDraft(structuredAgentSessionDraftScopeKey('s'), { text }, 'immediate')
}

/** A chat whose fork stays pending from its request until the test settles it, as the pane's does. */
function useOpeningChat(settled: Promise<NativeChatForkOutcome>) {
  const [pendingItemId, setPendingItemId] = useState<string | null>(null)
  const fork = forkSurface({
    pendingItemId,
    request: async (throughItemId) => {
      setPendingItemId(throughItemId)
      try {
        return await settled
      } finally {
        setPendingItemId(null)
      }
    }
  })
  const sideChat = useNativeChatSideChat(fork)
  const command = useNativeChatSideChatCommand({
    structuredTransport: sideChat
      ? { sessionId: 's', onError: () => {}, capturePresentation: () => () => true, sideChat }
      : undefined,
    picker: {
      isPickedSkill: () => false,
      completeItem: () => {},
      autocomplete: { mode: 'none' }
    },
    editor: { setCaret: () => {} }
  })
  return { sideChat, command }
}

function sendButtonFor(draft: string, sideChatOpening: boolean, sideChatSent = sideChatOpening) {
  return nativeChatComposerSendState({
    agent: 'claude',
    draft,
    messageDelivery: true,
    imageAttachments: [],
    pastedTextSaving: false,
    disabled: false,
    structuredTransport: undefined,
    editSession: undefined,
    isWorking: true,
    canStop: true,
    orcaCommand: true,
    sideChatOpening,
    sideChatSent
  })
}

it('shows the side chat opening on Send from its first press until its fork settles', async () => {
  const fork = Promise.withResolvers<NativeChatForkOutcome>()
  const { result } = renderHook(() => useOpeningChat(fork.promise))
  act(() => result.current.sideChat!.reportForkPoint({ kind: 'ready', throughItemId: 'reply-1' }))
  const draft = '/side how to trigger the collapsing?'
  expect(result.current.command.opening(draft)).toBe(false)
  expect(sendButtonFor(draft, false)).toMatchObject({
    sendPending: false,
    sendButtonDisabled: false
  })

  let opened: Promise<unknown> = Promise.resolve()
  act(() => {
    opened = result.current.sideChat!.open('how to trigger the collapsing?')
  })

  // The first Send is taken: Send shows the fork opening and waits, while the question stays put.
  expect(result.current.command.opening(draft)).toBe(true)
  expect(sendButtonFor(draft, true)).toMatchObject({
    sendPending: true,
    sendButtonDisabled: true,
    sendBlockedReason: 'Forking this chat…'
  })
  // A message to the chat itself is not held by the side chat.
  expect(result.current.command.opening('keep going')).toBe(false)

  await act(async () => {
    fork.resolve({ question: 'sent' })
    await opened
  })
  expect(result.current.command.opening(draft)).toBe(false)
  await expect(opened).resolves.toEqual({ started: true })
})

it('clears the opening state when the fork fails, so the question can be sent again', async () => {
  const fork = Promise.withResolvers<NativeChatForkOutcome>()
  const { result } = renderHook(() => useOpeningChat(fork.promise))
  act(() => result.current.sideChat!.reportForkPoint({ kind: 'ready', throughItemId: 'reply-1' }))
  let opened: Promise<unknown> = Promise.resolve()
  act(() => {
    opened = result.current.sideChat!.open('question')
  })
  expect(result.current.sideChat!.opening).toBe(true)

  await act(async () => {
    fork.resolve({ question: 'failed' })
    await opened
  })
  expect(result.current.sideChat!.opening).toBe(false)
  expect(result.current.sideChat!.notReadyReason).toBeNull()
  await expect(opened).resolves.toEqual({ started: false })
})

it('shows Send going out only for the side question that was sent', async () => {
  const fork = Promise.withResolvers<NativeChatForkOutcome>()
  const { result } = renderHook(() => useOpeningChat(fork.promise))
  act(() => result.current.sideChat!.reportForkPoint({ kind: 'ready', throughItemId: 'reply-1' }))
  const draft = '/side how to trigger the collapsing?'
  writeDraft(draft)

  act(() => {
    expect(result.current.command.consume(draft)).toBe(true)
  })
  expect(result.current.command.sent(draft)).toBe(true)
  // Sent again while it opens: refused, and the first Send still shows it going out.
  act(() => {
    result.current.command.consume(draft)
  })
  await act(async () => {})
  expect(result.current.command.sent(draft)).toBe(true)
  // Another side question typed meanwhile waits, without claiming to be going out.
  const typed = '/side something else'
  expect(result.current.command.opening(typed)).toBe(true)
  expect(result.current.command.sent(typed)).toBe(false)
  expect(sendButtonFor(typed, true, false)).toMatchObject({
    sendPending: false,
    sendButtonDisabled: true,
    sendBlockedReason: 'Forking this chat…'
  })

  await act(async () => {
    fork.resolve({ question: 'sent' })
    await fork.promise
  })
  expect(result.current.command.sent(draft)).toBe(false)
  expect(result.current.command.opening(typed)).toBe(false)
})

it('keeps the sent side question going out when the chat view is released and returns', async () => {
  const tab = { tabId: 'tab-1', worktreeId: 'wt-1' }
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
      [tab.worktreeId]: [{ id: tab.tabId } as Tab]
    }
  })
  const inTab = ({ children }: { children: ReactNode }) => (
    <NativeChatViewTabContext value={tab}>{children}</NativeChatViewTabContext>
  )
  const fork = Promise.withResolvers<{ started: boolean }>()
  // The fork's own pending guard outlives the view; this chat stays opening throughout.
  const sideChat: NativeChatSideChat = {
    notReadyReason: null,
    opening: true,
    finishedForkItemId: 'reply-1',
    reportForkPoint: () => {},
    open: () => fork.promise
  }
  const useCommand = () =>
    useNativeChatSideChatCommand({
      structuredTransport: {
        sessionId: 's',
        onError: () => {},
        capturePresentation: () => () => true,
        sideChat
      },
      picker: {
        isPickedSkill: () => false,
        completeItem: () => {},
        autocomplete: { mode: 'none' }
      },
      editor: { setCaret: () => {} }
    })
  const draft = '/side question'
  writeDraft(draft)
  try {
    const first = renderHook(useCommand, { wrapper: inTab })
    act(() => {
      first.result.current.consume(draft)
    })
    expect(first.result.current.sent(draft)).toBe(true)
    first.unmount()

    const returned = renderHook(useCommand, { wrapper: inTab })
    expect(returned.result.current.sent(draft)).toBe(true)

    await act(async () => {
      fork.resolve({ started: true })
      await fork.promise
    })
    expect(returned.result.current.sent(draft)).toBe(false)
  } finally {
    releaseNativeChatViewTabs([tab.tabId])
  }
})
