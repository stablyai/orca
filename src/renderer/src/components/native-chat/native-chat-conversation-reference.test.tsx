// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'
import { toast } from 'sonner'
import { launchPromptText } from '../agent/launch-prompt-attachments'
import { dispatchNativeChatStructuredComposerText } from './composer/submit/native-chat-structured-composer-dispatch'
import { addConversationReferenceToComposer } from './conversation-reference-insertion'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import {
  CONVERSATION_REFERENCE_DRAG_TYPE,
  conversationReferenceUri,
  type ConversationReference
} from '#shared/conversation-reference'
import type {
  AttachmentInsertion,
  NativeChatComposerInput
} from './composer/editor/native-chat-composer-input'
import {
  conversationReferenceDropTarget,
  forwardConversationReferenceDrop
} from '@/lib/conversation-reference-drop-target'
import AiVaultSessionDropLayer from '../tab-group/drag/AiVaultSessionDropLayer'
import { AI_VAULT_SESSION_DRAG_TYPE } from '@/lib/agent-session/resume/history/ai-vault-session-drag'

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps image paths and exactly one reference guide in a new agent prompt', async () => {
  const link =
    '[Source](orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=local)'
  const draft = `Compare [Image](orca-image:photo) with ${link}`
  let prompt = ''
  await dispatchNativeChatStructuredComposerText(
    {
      preserveImageReferences: true,
      capturePresentation: () => () => true,
      dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
      send(text, attachments) {
        prompt = launchPromptText({ text, attachments })
        return true
      },
      optionsSurface: {
        getSnapshot: () => [],
        setOption: vi.fn(),
        invokeAction: vi.fn(),
        subscribe: () => () => {}
      },
      optionSnapshot: [],
      runtime: 'local',
      runtimeEnvironmentId: null,
      sessionId: 'launch',
      onError: vi.fn()
    },
    draft,
    [{ id: 'photo', path: 'photo.png' }]
  )
  expect(prompt).toContain(`Compare @photo.png with ${link}`)
  expect(prompt.match(/<orca-conversation-references>/g)).toEqual([
    '<orca-conversation-references>'
  ])
  expect(prompt).toContain('orca conversation read')
  expect(prompt).toContain('orca conversation search')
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
    expect(text.slice(selectionStart, selectionEnd)).toBe('Keep my draft')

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
  composer.getBoundingClientRect = () => new DOMRect(10, 10, 190, 90)
  document.body.appendChild(composer)
  try {
    const sessionOnlyTransfer = createMockDataTransfer({
      [AI_VAULT_SESSION_DRAG_TYPE]: JSON.stringify({
        agent: 'claude',
        sessionId: 'ssh-only',
        command: 'claude'
      })
    })
    const dropEvent = createDragEvent('drop', sessionOnlyTransfer, 50, 50)

    // Session-only drags are not forwarded to composer reference drops.
    expect(forwardConversationReferenceDrop(dropEvent)).toBe(false)

    const { container } = render(<AiVaultSessionDropLayer worktreeId="wt-1" enabled />)
    const layer = container.querySelector('[data-ai-vault-session-drop-layer="true"]')
    if (!(layer instanceof HTMLElement)) {
      throw new Error('Missing session drop layer')
    }
    layer.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400)

    const dragOverEvent = createDragEvent('dragover', sessionOnlyTransfer, 50, 50)
    fireEvent(layer, dragOverEvent)
    expect(sessionOnlyTransfer.dropEffect).toBe('copy')

    window.dispatchEvent(dropEvent)
    expect(errorToast).toHaveBeenCalledWith('Drop onto a terminal pane to resume this session.')
  } finally {
    composer.remove()
  }
})

function createMockDataTransfer(entries: Record<string, string>): DataTransfer {
  const transfer = new DataTransfer()
  for (const [key, value] of Object.entries(entries)) {
    transfer.setData(key, value)
  }
  return transfer
}

function createDragEvent(
  type: 'dragover' | 'drop',
  dataTransfer: DataTransfer,
  x: number,
  y: number
): DragEvent {
  const event = new DragEvent(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    clientX: { value: x },
    clientY: { value: y },
    dataTransfer: { value: dataTransfer }
  })
  return event
}

it('forwards a history reference drop only once when multiple AiVaultSessionDropLayer instances are enabled', () => {
  const composer = document.createElement('div')
  composer.setAttribute('data-conversation-reference-drop', 'true')
  composer.getBoundingClientRect = () => new DOMRect(10, 10, 190, 90)
  const composerChild = document.createElement('div')
  composer.appendChild(composerChild)
  document.body.appendChild(composer)

  const receivedDrops: DragEvent[] = []
  composer.addEventListener('drop', (event) => {
    receivedDrops.push(event)
  })

  try {
    render(
      <>
        <AiVaultSessionDropLayer worktreeId="wt-main" enabled />
        <AiVaultSessionDropLayer worktreeId="wt-floating" enabled />
      </>
    )

    const referenceTransfer = createMockDataTransfer({
      [AI_VAULT_SESSION_DRAG_TYPE]: JSON.stringify({
        agent: 'claude',
        sessionId: 's-1',
        command: 'claude'
      }),
      [CONVERSATION_REFERENCE_DRAG_TYPE]: JSON.stringify({
        source: { kind: 'transcript', agent: 'claude', sessionId: 's-1' },
        title: 'Earlier work',
        executionHostId: 'local'
      })
    })

    // Dropping on an overlay outside the composer forwards once across both window capture listeners.
    const overlayDrop = createDragEvent('drop', referenceTransfer, 50, 50)
    window.dispatchEvent(overlayDrop)
    expect(receivedDrops).toHaveLength(1)
    expect(receivedDrops[0]?.dataTransfer).toBe(referenceTransfer)

    // Dropping directly on the composer preserves normal propagation and still delivers once.
    const directDrop = createDragEvent('drop', referenceTransfer, 50, 50)
    composerChild.dispatchEvent(directDrop)
    expect(receivedDrops).toHaveLength(2)
    expect(receivedDrops[1]).toBe(directDrop)
  } finally {
    composer.remove()
  }
})

it('ignores a background composer obscured by a floating terminal surface while still matching an unobstructed composer', () => {
  const composer = document.createElement('div')
  composer.setAttribute('data-conversation-reference-drop', 'true')
  composer.getBoundingClientRect = () => new DOMRect(10, 10, 290, 190)
  const composerInput = document.createElement('textarea')
  composer.appendChild(composerInput)

  const floatingPanel = document.createElement('div')
  floatingPanel.setAttribute('data-floating-terminal-panel', '')
  const floatingPane = document.createElement('div')
  floatingPane.setAttribute('data-tab-group-body-id', 'floating-group-1')
  floatingPane.setAttribute('data-worktree-id', 'wt-floating')
  floatingPane.getBoundingClientRect = () => new DOMRect(10, 10, 190, 190)
  floatingPanel.appendChild(floatingPane)

  document.body.appendChild(composer)
  document.body.appendChild(floatingPanel)

  const { container } = render(
    <>
      <AiVaultSessionDropLayer worktreeId="wt-main" enabled />
      <AiVaultSessionDropLayer worktreeId="wt-floating" enabled />
    </>
  )
  const layers = container.querySelectorAll<HTMLElement>(
    '[data-ai-vault-session-drop-layer="true"]'
  )
  const mainLayer = layers[0]!
  const floatingLayer = layers[1]!
  for (const layer of [mainLayer, floatingLayer]) {
    layer.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400)
  }

  const originalElementsFromPoint = document.elementsFromPoint
  Object.defineProperty(document, 'elementsFromPoint', {
    configurable: true,
    value: (x: number, _y: number) =>
      x < 200
        ? [
            floatingLayer,
            floatingPane,
            floatingPanel,
            mainLayer,
            composerInput,
            composer,
            document.body
          ]
        : [mainLayer, composerInput, composer, document.body]
  })

  try {
    // Under the floating terminal panel (x=50), the obscured background composer must not match.
    expect(conversationReferenceDropTarget({ x: 50, y: 50 })).toBeNull()

    // Outside the floating panel (x=250), the unobstructed composer still matches through the drag overlay.
    expect(conversationReferenceDropTarget({ x: 250, y: 50 })).toBe(composer)

    const sessionTransfer = createMockDataTransfer({
      [AI_VAULT_SESSION_DRAG_TYPE]: JSON.stringify({
        agent: 'claude',
        sessionId: 's-2',
        command: 'claude'
      })
    })
    const dragOverFloating = createDragEvent('dragover', sessionTransfer, 50, 50)
    fireEvent(floatingLayer, dragOverFloating)
    expect(sessionTransfer.dropEffect).toBe('copy')
    expect(floatingLayer.querySelector('.tab-drop-overlay')).not.toBeNull()
  } finally {
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: originalElementsFromPoint
    })
    floatingPanel.remove()
    composer.remove()
  }
})
