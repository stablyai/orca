// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import { useNativeChatPtyComposerSend } from './use-native-chat-pty-composer-send'
import { getNativeChatAnnotationsStore } from '@/store/native-chat/annotations/native-chat-annotations-store'
import { restoreNativeChatPtyAnnotationMessage } from '@/store/native-chat/annotations/native-chat-pty-annotation-retry'
import { useNativeChatPendingDelivery } from '../../session/terminal/delivery/use-native-chat-pending-delivery'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  dispatchNativeChatStructuredComposerText,
  structuredDeliveryCallbacks
} from './native-chat-structured-composer-dispatch'
import { prepareNativeChatAnnotatedMessage } from '@/store/native-chat/annotations/native-chat-annotation-delivery'
import type { NativeChatResolvedTarget } from './native-chat-composer-target'
vi.mock('@/lib/agent-session/telemetry/native-chat-telemetry', () => ({
  emitNativeChatMessageSent: vi.fn()
}))

const runtimeSend = vi.hoisted(() => ({
  sendNativeChatMessage: vi.fn(
    (
      _ptyId?: string,
      _text?: string,
      _options?: {
        onDeliverySettled?: (acknowledged: boolean) => void
        onWriteRejected?: () => void
      }
    ) => ({})
  ),
  sendNativeChatTypedCommand: vi.fn(() => ({})),
  sendWithImages: vi.fn((): { outcome?: Promise<'not-submitted' | 'submitted'> } => ({}))
}))
vi.mock('../../session/terminal/send/native-chat-runtime-image-send', () => ({
  sendNativeChatMessageWithImageAttachments: runtimeSend.sendWithImages
}))
vi.mock('../../session/terminal/send/native-chat-runtime-send', async (load) => ({
  ...(await load<object>()),
  sendNativeChatMessage: runtimeSend.sendNativeChatMessage,
  sendNativeChatTypedCommand: runtimeSend.sendNativeChatTypedCommand
}))

describe('annotation delivery recovery', () => {
  beforeEach(async () => {
    localStorage.clear()
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    await hydrateNativeChatComposerDrafts()
    runtimeSend.sendNativeChatMessage.mockClear()
    runtimeSend.sendNativeChatTypedCommand.mockClear()
    runtimeSend.sendWithImages.mockClear()
  })
  afterEach(() => cleanup())

  it('reconciles original annotation revisions when a failed PTY send succeeds on retry without consuming newer annotations', () => {
    const scope = 'pty-retry-annotations'
    const store = getNativeChatAnnotationsStore(scope)
    const first = store.add(
      { messageId: 'reply-1', quote: 'First quote', startOffset: 0 },
      'First comment'
    )
    if (!first) {
      throw new Error('Missing note')
    }
    let nextPending = 0
    const { result } = renderHook(() =>
      useNativeChatPtyComposerSend({
        agent: 'codex',
        draft: 'Check this',
        annotationScopeKey: scope,
        draftScopeKey: 'pane:pty-retry-annotations',
        imageAttachments: [],
        disabled: false,
        isDispatchingSessionOption: false,
        launchDraftResolved: true,
        resolveTarget: (): NativeChatResolvedTarget => ({ ptyId: 'pty-1' }),
        onOptimisticSend: () => `pending-${++nextPending}`,
        onCommandSent: vi.fn(),
        classifySend: () => 'chat',
        sessionOptionsSurface: null,
        terminalTabId: 'tab-1',
        trackPendingSend: vi.fn(),
        setDraft: vi.fn(),
        setCaret: vi.fn(),
        clearSkillOrigin: vi.fn(),
        clearImageAttachments: vi.fn(),
        setNotice: vi.fn()
      })
    )
    act(() => {
      result.current()
    })
    const firstCall = runtimeSend.sendNativeChatMessage.mock.calls.at(-1)
    const sentText = firstCall?.[1]
    const firstOptions = firstCall?.[2]
    expect(sentText).toBe('Check this\n\n> First quote\n\nFirst comment')
    if (typeof sentText !== 'string') {
      throw new Error('Missing sent text')
    }

    // Initial PTY write fails: annotation remains in tray.
    act(() => {
      firstOptions?.onDeliverySettled?.(false)
    })
    expect(store.getSnapshot().notes).toEqual([first])

    // Add a newer annotation before retrying the failed message.
    const newer = store.add(
      { messageId: 'reply-2', quote: 'Second quote', startOffset: 0 },
      'Second comment'
    )
    if (!newer) {
      throw new Error('Missing newer note')
    }

    // Retry resends the original formatted text and does not re-read newer annotations.
    act(() => {
      result.current({ text: sentText, pendingId: 'pending-1' })
    })
    const retryCall = runtimeSend.sendNativeChatMessage.mock.calls.at(-1)
    expect(retryCall?.[1]).toBe(sentText)
    const retryOptions = retryCall?.[2]
    expect(retryOptions?.onDeliverySettled).toBeTypeOf('function')

    // Once retry succeeds, original revision is consumed and newer annotation stays in tray.
    act(() => {
      retryOptions?.onDeliverySettled?.(true)
    })
    expect(store.getSnapshot().notes).toEqual([newer])
  })

  it('restores original editable text without duplicating retained annotations when editing a failed PTY send', () => {
    const scope = 'pty-edit-failed-annotations'
    const paneKey = 'pane:pty-edit-failed-annotations'
    const store = getNativeChatAnnotationsStore(scope)
    const first = store.add(
      { messageId: 'reply-1', quote: 'First quote', startOffset: 0 },
      'First comment'
    )
    if (!first) {
      throw new Error('Missing note')
    }
    const delivery = renderHook(() =>
      useNativeChatPendingDelivery({
        paneKey,
        terminalTabId: 'tab-1',
        agent: 'claude',
        turnEpoch: null,
        session: { messages: [], hasMore: false }
      })
    )
    const composer = renderHook(() =>
      useNativeChatPtyComposerSend({
        agent: 'claude',
        draft: 'Check this',
        annotationScopeKey: scope,
        draftScopeKey: paneKey,
        imageAttachments: [],
        disabled: false,
        isDispatchingSessionOption: false,
        launchDraftResolved: true,
        resolveTarget: (): NativeChatResolvedTarget => ({ ptyId: 'pty-1' }),
        onOptimisticSend: (text, imagePaths, recovery) =>
          delivery.result.current.record(text, imagePaths, recovery),
        optimisticSendOutcome: {
          reject: (id) => delivery.result.current.reject(id),
          holdUnconfirmed: (id, showNotice) =>
            delivery.result.current.holdUnconfirmed(id, showNotice),
          holdUnanswered: (id) => delivery.result.current.holdUnanswered(id),
          returnToComposer: (id) => delivery.result.current.returnToComposer(id)
        },
        onCommandSent: vi.fn(),
        classifySend: () => 'chat',
        sessionOptionsSurface: null,
        terminalTabId: 'tab-1',
        trackPendingSend: vi.fn(),
        setDraft: vi.fn(),
        setCaret: vi.fn(),
        clearSkillOrigin: vi.fn(),
        clearImageAttachments: vi.fn(),
        setNotice: vi.fn()
      })
    )
    act(() => {
      composer.result.current()
    })
    const firstCall = runtimeSend.sendNativeChatMessage.mock.calls.at(-1)
    const firstOptions = firstCall?.[2]
    expect(firstCall?.[1]).toBe('Check this\n\n> First quote\n\nFirst comment')

    // Reject the PTY send so the failed notice appears with Edit.
    act(() => {
      firstOptions?.onWriteRejected?.()
      firstOptions?.onDeliverySettled?.(false)
    })
    const pendingEntry = delivery.result.current.pending[0]
    expect(pendingEntry).toBeDefined()

    // Update the annotation to a newer revision before clicking Edit.
    expect(store.update(first.id, 'Updated comment')).toBe(true)

    const notice = delivery.result.current.notices.get(`pending:${pendingEntry!.id}`)
    expect(notice?.onEdit).toBeTypeOf('function')
    act(() => {
      notice?.onEdit?.()
    })

    // Composer receives only the original editable text, and the newer annotation revision is preserved.
    expect(readNativeChatComposerDraft(paneKey).text).toBe('Check this')
    expect(store.getSnapshot().notes.map((note) => note.comment)).toEqual(['Updated comment'])
    // Retry record is discarded after Edit.
    expect(restoreNativeChatPtyAnnotationMessage(pendingEntry!.id, pendingEntry!.text)).toBe(
      pendingEntry!.text
    )
    // Next normal send formats the retained annotation once (not duplicated).
    expect(
      prepareNativeChatAnnotatedMessage(scope, readNativeChatComposerDraft(paneKey).text).text
    ).toBe('Check this\n\n> First quote\n\nUpdated comment')
    delivery.unmount()
    composer.unmount()
  })

  it('refuses structured composer dispatch when annotation delivery receipt storage is full', async () => {
    const scope = 'structured-reserve-full'
    const store = getNativeChatAnnotationsStore(scope)
    store.add({ messageId: 'reply-1', quote: 'Quoted text', startOffset: 0 }, 'Needs receipt')
    const write = localStorage.setItem.bind(localStorage)
    const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.includes(':delivery:')) {
        throw new Error('Receipt storage full')
      }
      write(key, value)
    })
    try {
      const annotated = prepareNativeChatAnnotatedMessage(scope, 'Draft')
      const transport: NativeChatStructuredComposerTransport = {
        capturePresentation: () => () => true,
        dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
        optionsSurface: {
          getSnapshot: () => [],
          setOption: vi.fn(),
          invokeAction: vi.fn(),
          subscribe: () => () => {}
        },
        optionSnapshot: [],
        onError: vi.fn(),
        runtime: 'local',
        runtimeEnvironmentId: null,
        sessionId: 'sess-full',
        send: vi.fn((_text, _attachments, request) => {
          if (request?.onCreated?.('msg-full') === false) {
            return false
          }
          return true
        })
      }
      const callbacks = structuredDeliveryCallbacks(annotated, undefined, transport)
      const result = await dispatchNativeChatStructuredComposerText(
        transport,
        annotated.text,
        [],
        [],
        callbacks
      )
      expect(result.accepted).toBe(false)
      expect(result.error).toBe('Receipt storage full')
      expect(store.getSnapshot().notes).toHaveLength(1)
      expect(store.getSnapshot().persistenceError).toBe('Receipt storage full')
    } finally {
      blocked.mockRestore()
    }
  })
})
