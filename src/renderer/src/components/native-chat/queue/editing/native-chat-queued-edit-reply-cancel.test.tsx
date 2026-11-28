// @vitest-environment happy-dom
// A queued reply over the size limit only because of its quote: removing the quote must let Save
// and keyboard submission through, while words still over the limit stay blocked.
import { act, cleanup, renderHook } from '@testing-library/react'
import { useReducer, useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MAX_PROMPT_BYTES } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { withNativeChatReplyContext } from '../../composer/reply/native-chat-reply-quote'
import {
  cancelNativeChatReplyTarget,
  resetNativeChatReplyTargetsForTests
} from '../../composer/reply/native-chat-reply-target'
import type { NativeChatComposerHandle } from '../../composer/native-chat-composer-types'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import { createNativeChatQueuedEditDraft } from './native-chat-queued-edit-draft'
import {
  nativeChatQueuedEditEditor,
  useNativeChatQueuedEditLifetime,
  type NativeChatQueuedEditSession
} from './native-chat-queued-edit-session'
import { useNativeChatComposerEditSession } from './use-native-chat-composer-edit-session'

beforeEach(() => {
  localStorage.clear()
  resetNativeChatReplyTargetsForTests()
  clearNativeChatComposerDraftsForTests()
})
afterEach(() => cleanup())

function openEdit(words: string) {
  const text = withNativeChatReplyContext(
    words,
    { author: 'agent', excerpt: 'Updated the cards. '.repeat(20).trim() },
    'Claude'
  )
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the editor reads the draft fields, body, scope and save state only.
  const edit = {
    ...createNativeChatQueuedEditDraft(body, 'agent-session:chat'),
    scope: 'scope',
    messageId: 'card',
    body,
    acquiring: false,
    uncertain: false,
    closed: false,
    pendingClose: false,
    lease: { end: () => {} }
  } as unknown as NativeChatQueuedEditSession
  const save = vi.fn()
  const hook = renderHook(() => {
    const [, rerender] = useReducer((count: number) => count + 1, 0)
    const active = useRef<NativeChatQueuedEditSession | null>(edit)
    const reopen = useRef<{ scope: string; messageId: string; stale: string } | null>(null)
    useNativeChatQueuedEditLifetime({
      scope: 'scope',
      shownScope: edit.scopeKey,
      active,
      reopen,
      close: () => {},
      render: () => rerender()
    })
    const editor = nativeChatQueuedEditEditor(edit, 'scope', false, false, save, () => {})!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the edit session only attaches `submit` to this handle.
    const handle = useRef({} as NativeChatComposerHandle)
    const { send } = useNativeChatComposerEditSession({
      editSession: editor,
      root: { current: null },
      handle,
      ref: null,
      draftScopeKey: editor.draftScopeKey,
      agent: 'claude',
      structuredTransport: undefined,
      sendStructured: vi.fn(),
      ptyCommandRouting: {
        agent: 'claude',
        disabled: false,
        isDispatchingSessionOption: false,
        resolveTarget: () => null,
        sessionOptionsSurface: null,
        trackPendingSend: vi.fn(),
        setDraft: vi.fn(),
        setCaret: vi.fn(),
        setActiveSuggestion: vi.fn(),
        clearSkillOrigin: vi.fn(),
        clearImageAttachments: vi.fn(),
        setNotice: vi.fn()
      },
      setNotice: vi.fn(),
      disabled: false,
      sendHeld: false,
      sendMessage: vi.fn(),
      completeItem: vi.fn()
    })
    return { editor, send }
  })
  return { edit, save, hook }
}

it('removing the quote that put a queued reply over the limit re-enables Save and keyboard submission', () => {
  // The words fit; the quote in front of them does not.
  const { edit, save, hook } = openEdit('a'.repeat(MAX_PROMPT_BYTES - 64))
  expect(hook.result.current.editor.canSave).toBe(false)
  act(() => hook.result.current.send())
  expect(save).not.toHaveBeenCalled()
  act(() => {
    cancelNativeChatReplyTarget(edit.scopeKey)
  })
  // Save's button reads `canSave`; Enter goes through the edit session's send.
  expect(hook.result.current.editor.canSave).toBe(true)
  act(() => hook.result.current.send())
  expect(save).toHaveBeenCalledTimes(1)
})

it('words still over the limit after removing the quote stay blocked', () => {
  const { edit, save, hook } = openEdit('a'.repeat(MAX_PROMPT_BYTES + 64))
  act(() => {
    cancelNativeChatReplyTarget(edit.scopeKey)
  })
  expect(hook.result.current.editor.canSave).toBe(false)
  act(() => hook.result.current.send())
  expect(save).not.toHaveBeenCalled()
})
