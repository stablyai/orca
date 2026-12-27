// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import {
  AppStateViewContext,
  createPausedAppStateView
} from '@/store/retained-views/app-state-view'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  addNativeChatPendingAttachment,
  clearNativeChatPendingAttachments,
  dropNativeChatPendingAttachmentsWhere
} from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  clearNativeChatComposerDraftIfUnchanged,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { useNativeChatSessionHasDraft } from './use-native-chat-session-has-draft'

const SESSION_A = '11111111-1111-4111-8111-111111111111'
const SESSION_B = '22222222-2222-4222-8222-222222222222'
const SCOPE_A = 'agent-session:11111111-1111-4111-8111-111111111111'
const LEAF_A = '33333333-3333-4333-8333-333333333333'
const LEAF_B = '44444444-4444-4444-8444-444444444444'
const PTY_PANE = 'pty-tab-1:33333333-3333-4333-8333-333333333333'

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
  dropNativeChatPendingAttachmentsWhere(() => true)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('reactively attributes restored and live drafts only to their structured session', async () => {
  const paneA = chatPaneKey(SESSION_A)
  const paneB = chatPaneKey(SESSION_B)

  const storage = createMemoryNativeChatComposerDraftStorage()
  await storage.write(SCOPE_A, { text: 'Restored draft', images: [], savedAt: 50 })
  setNativeChatComposerDraftStorageForTests(storage)

  const { result } = renderHook(() => [
    useNativeChatSessionHasDraft(paneA),
    useNativeChatSessionHasDraft(paneB)
  ])
  expect(result.current).toEqual([false, false])

  await act(async () => {
    await hydrateNativeChatComposerDrafts()
  })
  expect(result.current).toEqual([true, false])

  act(() => updateNativeChatComposerDraft(SCOPE_A, { text: ' \n\t ' }, 'immediate'))
  expect(result.current).toEqual([false, false])

  const sent = { text: 'New draft', images: [] }
  act(() => updateNativeChatComposerDraft(SCOPE_A, sent, 'immediate'))
  expect(result.current).toEqual([true, false])

  act(() => {
    clearNativeChatComposerDraftIfUnchanged(SCOPE_A, sent)
  })
  expect(result.current).toEqual([false, false])

  act(() => {
    updateNativeChatComposerDraft(
      SCOPE_A,
      { images: [{ id: 'image-1', path: '/tmp/draft.png' }] },
      'immediate'
    )
  })
  expect(result.current).toEqual([true, false])

  act(() => updateNativeChatComposerDraft(SCOPE_A, { images: [] }, 'immediate'))
  expect(result.current).toEqual([false, false])

  act(() => {
    addNativeChatPendingAttachment(SCOPE_A, { id: 'upload-1', path: '', pending: true })
  })
  expect(result.current).toEqual([true, false])

  act(() => clearNativeChatPendingAttachments(SCOPE_A))
  expect(result.current).toEqual([false, false])
})

it('resumes current drafts after disabling or pausing and excludes legacy numeric panes', () => {
  const paneA = chatPaneKey(SESSION_A)
  const legacyPane = 'pty-tab-legacy:1'
  for (const scope of [legacyPane, PTY_PANE]) {
    updateNativeChatComposerDraft(scope, { text: 'Unsent draft' }, 'immediate')
  }

  const pausedView = createPausedAppStateView()
  let paused = false
  const { result, rerender } = renderHook(
    (enabled: boolean) => [
      useNativeChatSessionHasDraft(paneA, enabled),
      useNativeChatSessionHasDraft(legacyPane),
      useNativeChatSessionHasDraft(PTY_PANE)
    ],
    {
      initialProps: false,
      wrapper: ({ children }) =>
        createElement(AppStateViewContext.Provider, { value: paused ? pausedView : null }, children)
    }
  )
  act(() => updateNativeChatComposerDraft(SCOPE_A, { text: 'While collapsed' }, 'immediate'))
  expect(result.current).toEqual([false, false, true])
  rerender(true)
  expect(result.current).toEqual([true, false, true])

  paused = true
  rerender(true)
  act(() => updateNativeChatComposerDraft(SCOPE_A, { text: '' }, 'immediate'))
  rerender(true)
  expect(result.current).toEqual([true, false, true])
  paused = false
  rerender(true)
  expect(result.current).toEqual([false, false, true])
})

it('requires a matching single leaf for title-derived panes and scopes explicit split panes by leaf', () => {
  const otherPane = `pty-tab-1:${LEAF_B}`
  updateNativeChatComposerDraft(PTY_PANE, { text: 'First leaf draft' }, 'immediate')
  const { result } = renderHook(() => [
    useNativeChatSessionHasDraft(PTY_PANE, true, true),
    useNativeChatSessionHasDraft(PTY_PANE, true, false),
    useNativeChatSessionHasDraft(otherPane, true, false)
  ])
  expect(result.current).toEqual([false, true, false])

  const setLayout = (root: TerminalPaneLayoutNode, activeLeafId: string) => {
    act(() => {
      useAppStore.setState({
        terminalLayoutsByTabId: { 'pty-tab-1': { root, activeLeafId, expandedLeafId: null } }
      })
    })
  }
  setLayout({ type: 'leaf', leafId: LEAF_A }, LEAF_A)
  expect(result.current).toEqual([true, true, false])

  setLayout({ type: 'leaf', leafId: LEAF_B }, LEAF_B)
  expect(result.current).toEqual([false, true, false])

  setLayout(
    {
      type: 'split',
      direction: 'vertical',
      first: { type: 'leaf', leafId: LEAF_A },
      second: { type: 'leaf', leafId: LEAF_B }
    },
    LEAF_A
  )
  expect(result.current).toEqual([false, true, false])
})

it('still attributes structured chat drafts when marked title-derived without a layout entry', () => {
  const paneA = chatPaneKey(SESSION_A)
  const { result } = renderHook(() => useNativeChatSessionHasDraft(paneA, true, true))
  expect(result.current).toBe(false)

  act(() => {
    updateNativeChatComposerDraft(SCOPE_A, { text: 'Structured draft' }, 'immediate')
  })
  expect(result.current).toBe(true)
})

it('keeps title-derived split panes unattributed even when expanded and tracks pending attachments across layout changes', () => {
  const setLayout = (
    root: TerminalPaneLayoutNode,
    activeLeafId: string,
    expandedLeafId: string | null
  ) => {
    act(() => {
      useAppStore.setState({
        terminalLayoutsByTabId: { 'pty-tab-1': { root, activeLeafId, expandedLeafId } }
      })
    })
  }
  const splitRoot: TerminalPaneLayoutNode = {
    type: 'split',
    direction: 'vertical',
    first: { type: 'leaf', leafId: LEAF_A },
    second: { type: 'leaf', leafId: LEAF_B }
  }
  setLayout(splitRoot, LEAF_A, LEAF_A)
  act(() => {
    addNativeChatPendingAttachment(PTY_PANE, { id: 'upload-split', path: '', pending: true })
  })
  const { result } = renderHook(() => useNativeChatSessionHasDraft(PTY_PANE, true, true))
  expect(result.current).toBe(false)

  setLayout({ type: 'leaf', leafId: LEAF_A }, LEAF_A, null)
  expect(result.current).toBe(true)

  setLayout(splitRoot, LEAF_A, null)
  expect(result.current).toBe(false)

  act(() => clearNativeChatPendingAttachments(PTY_PANE))
  setLayout({ type: 'leaf', leafId: LEAF_A }, LEAF_A, null)
  expect(result.current).toBe(false)
})

it('rejects malformed pane keys even when drafts exist under those raw keys', () => {
  const malformedKeys = ['', 'pty-tab-1:', `:${LEAF_A}`, `a:b:${LEAF_A}`]
  for (const key of malformedKeys) {
    updateNativeChatComposerDraft(key, { text: 'Should be ignored' }, 'immediate')
  }
  const { result } = renderHook(() => malformedKeys.map((key) => useNativeChatSessionHasDraft(key)))
  expect(result.current).toEqual([false, false, false, false])
})

it('unsubscribes from the previous session when paneKey changes in place', () => {
  const paneA = chatPaneKey(SESSION_A)
  const paneB = chatPaneKey(SESSION_B)
  updateNativeChatComposerDraft(SCOPE_A, { text: 'Session A draft' }, 'immediate')

  const { result, rerender } = renderHook(
    ({ paneKey }: { paneKey: string }) => useNativeChatSessionHasDraft(paneKey),
    { initialProps: { paneKey: paneA } }
  )
  expect(result.current).toBe(true)

  rerender({ paneKey: paneB })
  expect(result.current).toBe(false)

  act(() => {
    updateNativeChatComposerDraft(SCOPE_A, { text: '' }, 'immediate')
    updateNativeChatComposerDraft(SCOPE_A, { text: 'Still A' }, 'immediate')
  })
  expect(result.current).toBe(false)

  act(() => {
    updateNativeChatComposerDraft(
      `agent-session:${SESSION_B}`,
      { text: 'Session B draft' },
      'immediate'
    )
  })
  expect(result.current).toBe(true)
})
