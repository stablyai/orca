// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'
import { toast } from 'sonner'
import { addConversationReferenceToComposer } from './conversation-reference-insertion'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from './drafts/native-chat-draft-reset'
import {
  conversationReferenceUri,
  type ConversationReference
} from '../../../../shared/conversation-reference'
import type {
  AttachmentInsertion,
  NativeChatComposerInput
} from './composer/editor/native-chat-composer-input'
import { forwardConversationReferenceDrop } from '@/lib/conversation-reference-drop-target'
import AiVaultSessionDropLayer from '../tab-group/drag/AiVaultSessionDropLayer'
import { AI_VAULT_SESSION_DRAG_TYPE } from '@/lib/agent-session/resume/history/ai-vault-session-drag'

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps a delayed reference in its original draft after the destination changes', async () => {
  let scope = 'agent-session:target'
  const deferred = Promise.withResolvers<ConversationReference>()
  vi.stubGlobal('api', { aiVault: { createConversationReference: () => deferred.promise } })
  const pending = addConversationReferenceToComposer(
    {
      scope: () => scope,
      input: { current: null },
      element: () => null,
      environmentId: () => undefined,
      disabled: () => false,
      composing: () => false
    },
    {
      source: { kind: 'transcript', agent: 'claude', sessionId: 'source' },
      title: 'Earlier work',
      executionHostId: 'local'
    }
  )
  updateNativeChatComposerDraft(scope, { text: 'Keep this draft' }, 'immediate')
  scope = 'agent-session:other'
  const uri = conversationReferenceUri('12345678-1234-4234-8234-123456789abc')
  deferred.resolve({ uri, title: 'Earlier work', agent: 'claude' })
  await pending
  const draft = readNativeChatComposerDraft('agent-session:target')
  expect(draft.text).toContain('Keep this draft')
  expect(draft.text).toContain(`[Earlier work](${uri})`)
  expect(readNativeChatComposerDraft(scope).text).toBe('')
})

it('preserves a selection made while async reference creation is pending', async () => {
  const deferred = Promise.withResolvers<ConversationReference>()
  vi.stubGlobal('api', { aiVault: { createConversationReference: () => deferred.promise } })
  const container = document.createElement('div')
  document.body.appendChild(container)
  try {
    let text = 'Keep my draft'
    let selectionStart = text.length
    let selectionEnd = text.length
    const insertText = vi.fn((inserted: string) => {
      text = `${text.slice(0, selectionStart)}${inserted}${text.slice(selectionEnd)}`
      selectionStart += inserted.length
      selectionEnd = selectionStart
    })
    const input: NativeChatComposerInput = {
      get value() {
        return text
      },
      set value(next: string) {
        text = next
      },
      get selectionStart() {
        return selectionStart
      },
      get selectionEnd() {
        return selectionEnd
      },
      disabled: false,
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: (start: number | null, end: number | null) => {
        selectionStart = start ?? 0
        selectionEnd = end ?? 0
      },
      insertText
    }
    const pending = addConversationReferenceToComposer(
      {
        scope: () => 'agent-session:selection',
        input: { current: input },
        element: () => container,
        environmentId: () => undefined,
        disabled: () => false,
        composing: () => false
      },
      {
        source: { kind: 'transcript', agent: 'claude', sessionId: 'source' },
        title: 'Earlier work',
        executionHostId: 'local'
      }
    )
    // User selects existing draft text while reference creation is in flight.
    selectionStart = 0
    selectionEnd = text.length
    const uri = conversationReferenceUri('12345678-1234-4234-8234-123456789abc')
    deferred.resolve({ uri, title: 'Earlier work', agent: 'claude' })
    await pending
    expect(text).toBe(`Keep my draft[Earlier work](${uri}) `)

    // When captureInsertion is available, it inserts via the tracked position without calling insertText.
    const captured = Promise.withResolvers<ConversationReference>()
    vi.stubGlobal('api', { aiVault: { createConversationReference: () => captured.promise } })
    const insertedAtPoint = vi.fn(() => true)
    const disposed = vi.fn()
    const insertion: AttachmentInsertion = {
      point: { position: 4, order: 1, index: Infinity },
      active: () => true,
      dispose: disposed,
      focusIfUnchanged: vi.fn(),
      besideText: (fn) => fn(),
      reserve: () => insertion,
      insert: () => true,
      image: () => true,
      text: insertedAtPoint
    }
    const richInsertText = vi.fn()
    const richInput: NativeChatComposerInput = {
      ...input,
      captureInsertion: () => insertion,
      insertText: richInsertText
    }
    const richPending = addConversationReferenceToComposer(
      {
        scope: () => 'agent-session:rich-selection',
        input: { current: richInput },
        element: () => container,
        environmentId: () => undefined,
        disabled: () => false,
        composing: () => false
      },
      {
        source: { kind: 'transcript', agent: 'claude', sessionId: 'source' },
        title: 'Captured work',
        executionHostId: 'local'
      }
    )
    captured.resolve({ uri, title: 'Captured work', agent: 'claude' })
    await richPending
    expect(insertedAtPoint).toHaveBeenCalledWith(`[Captured work](${uri}) `)
    expect(richInsertText).not.toHaveBeenCalled()
    expect(disposed).toHaveBeenCalledTimes(1)
  } finally {
    container.remove()
  }
})

it('shows the terminal pane notice for session-only drags dropped over a composer', () => {
  const errorToast = vi.spyOn(toast, 'error').mockImplementation(() => '')
  const composer = document.createElement('div')
  composer.setAttribute('data-conversation-reference-drop', 'true')
  composer.getBoundingClientRect = () =>
    ({ left: 10, right: 200, top: 10, bottom: 100, width: 190, height: 90 }) as DOMRect
  document.body.appendChild(composer)
  try {
    const sessionOnlyTransfer = {
      types: [AI_VAULT_SESSION_DRAG_TYPE],
      dropEffect: 'none',
      getData: (type: string) =>
        type === AI_VAULT_SESSION_DRAG_TYPE
          ? JSON.stringify({ agent: 'claude', sessionId: 'ssh-only', command: 'claude' })
          : ''
    } as unknown as DataTransfer

    const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent
    Object.defineProperties(dropEvent, {
      clientX: { value: 50 },
      clientY: { value: 50 },
      dataTransfer: { value: sessionOnlyTransfer }
    })

    // Session-only drags are not forwarded to composer reference drops.
    expect(forwardConversationReferenceDrop(dropEvent)).toBe(false)

    const { container } = render(<AiVaultSessionDropLayer worktreeId="wt-1" enabled />)
    const layer = container.querySelector(
      '[data-ai-vault-session-drop-layer="true"]'
    ) as HTMLElement
    layer.getBoundingClientRect = () =>
      ({ left: 0, right: 400, top: 0, bottom: 400, width: 400, height: 400 }) as DOMRect

    const dragOverEvent = new Event('dragover', { bubbles: true, cancelable: true }) as DragEvent
    Object.defineProperties(dragOverEvent, {
      clientX: { value: 50 },
      clientY: { value: 50 },
      dataTransfer: { value: sessionOnlyTransfer }
    })
    fireEvent(layer, dragOverEvent)
    expect(sessionOnlyTransfer.dropEffect).toBe('copy')

    window.dispatchEvent(dropEvent)
    expect(errorToast).toHaveBeenCalledWith('Drop onto a terminal pane to resume this session.')
  } finally {
    composer.remove()
  }
})
