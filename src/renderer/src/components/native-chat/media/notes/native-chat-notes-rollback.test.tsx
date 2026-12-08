// @vitest-environment happy-dom
// Rollback of a failed notes hand-off removes only the hand-off's own image tokens and notes text,
// preserving pre-existing whitespace-only drafts and editor documents, and concurrent user whitespace.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '../../drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../drafts/native-chat-composer-draft-storage'
import { registerNativeChatComposerDestination } from '../../composer/focus/native-chat-composer-destination'
import type { NativeChatComposerHandle } from '../../composer/native-chat-composer-types'
import { insertImageReferences } from '../../composer/editor/native-chat-composer-image-references'
import { useNativeChatNotesEditor } from './use-native-chat-notes-editor'
import { useNativeChatNotesDelivery } from './use-native-chat-notes-delivery'
import { attachNativeChatNotes } from './native-chat-notes-handoff'
import { resetNativeChatNotesNoticesForTests } from './native-chat-notes-notice'
import type { NativeChatMediaNote } from './native-chat-media-notes'
import type * as DraftJournal from '../../drafts/native-chat-composer-draft-journal'
import { promptTextContent } from '../../composer/editor/native-chat-prompt-document-text'

const journal = vi.hoisted(() => ({ refuse: false }))
vi.mock('../../drafts/native-chat-composer-draft-journal', async (importOriginal) => {
  const actual = await importOriginal<typeof DraftJournal>()
  return {
    ...actual,
    journalNativeChatComposerDraftAddition: (
      ...args: Parameters<typeof actual.journalNativeChatComposerDraftAddition>
    ) => !journal.refuse && actual.journalNativeChatComposerDraftAddition(...args)
  }
})

vi.mock('./native-chat-media-notes-draw', () => ({
  drawNativeChatNotesImage: async () => new Blob(['png'], { type: 'image/png' })
}))

const A = 'agent-session:rollback'
const NOTES: NativeChatMediaNote[] = [
  { id: 'n1', number: 1, text: 'look here', mark: { kind: 'pin', x: 0.5, y: 0.5 } }
]
const LOADED = { size: { width: 10, height: 10 }, image: new Image() }
const noop = (): void => {}
const draft = (scope: string) => {
  const { text, images } = readNativeChatComposerDraft(scope)
  return { text, ids: images.map(({ id }) => id) }
}

type Handle = NativeChatComposerHandle & {
  attachGeneratedImage: Mock<(image: Blob) => Promise<string | null>>
}

function land(box: HTMLElement, id = 'marked'): string {
  const scope = box.dataset.nativeChatComposerScope!
  appendToNativeChatComposerDraft(scope, { images: [{ id, path: `/${id}.png` }] })
  insertImageReferences(scope, null, [id])
  return id
}

function handleFor(attach: () => Promise<string | null>): Handle {
  return {
    insertAgentReferences: () => false,
    focus: () => true,
    insertTypedText: () => false,
    acceptsText: () => true,
    appendText: noop,
    appendQuote: noop,
    handlePasteEvent: noop,
    pasteFromClipboard: noop,
    contains: () => false,
    notesBlocked: () => null,
    attachGeneratedImage: vi.fn(attach)
  }
}

function chatRoot() {
  const root = document.createElement('div')
  root.dataset.nativeChatRoot = 'true'
  const tile = document.createElement('button')
  root.append(tile)
  document.body.append(root)
  return {
    opener: { current: tile },
    box: (scope: string, handle: Handle) => {
      const element = document.createElement('div')
      element.dataset.nativeChatComposerScope = scope
      root.prepend(element)
      registerNativeChatComposerDestination(element, { current: handle }, true, scope)
      return { element }
    }
  }
}

function viewer(opener: { current: Element | null }) {
  return renderHook(() => {
    const editor = useNativeChatNotesEditor({ notes: NOTES })
    const delivery = useNativeChatNotesDelivery({
      opener,
      loaded: LOADED,
      editor,
      title: 'a.png',
      onOpenChange: vi.fn(),
      showPanel: noop,
      onRestored: noop
    })
    return { editor, delivery }
  })
}

beforeEach(async () => {
  localStorage.clear()
  clearNativeChatComposerDraftsForTests()
  resetNativeChatNotesNoticesForTests()
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  await hydrateNativeChatComposerDrafts()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  journal.refuse = false
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it('rollback preserves a pre-existing whitespace-only draft and its editor document', async () => {
  const wsDoc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: '   ', marks: [{ type: 'italic' }] }]
      }
    ]
  }
  updateNativeChatComposerDraft(A, { text: '   ', document: wsDoc }, 'immediate')
  const root = chatRoot()
  const box = root.box(
    A,
    handleFor(async () => land(box.element))
  )
  const view = viewer(root.opener)
  journal.refuse = true
  await act(async () => {
    await view.result.current.delivery.close()
  })
  const after = readNativeChatComposerDraft(A)
  expect(after.text).toBe('   ')
  expect(after.images).toEqual([])
  expect(after.document).toEqual(wsDoc)
})

it('rollback on a whitespace-only draft with editor chip insertion keeps both whitespace and document', async () => {
  const wsDoc = promptTextContent('   ')
  updateNativeChatComposerDraft(A, { text: '   ', document: wsDoc }, 'immediate')
  const root = chatRoot()
  root.box(
    A,
    handleFor(async () => {
      appendToNativeChatComposerDraft(A, { images: [{ id: 'marked', path: '/marked.png' }] })
      updateNativeChatComposerDraft(
        A,
        {
          text: '   [Image](orca-image:marked) ',
          document: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [
                  { type: 'text', text: '   ' },
                  { type: 'nativeChatImageReference', attrs: { attachmentId: 'marked' } },
                  { type: 'text', text: ' ' }
                ]
              }
            ]
          }
        },
        'immediate'
      )
      return 'marked'
    })
  )
  const view = viewer(root.opener)
  journal.refuse = true
  await act(async () => {
    await view.result.current.delivery.close()
  })
  const after = readNativeChatComposerDraft(A)
  expect(after.text).toBe('   ')
  expect(after.images).toEqual([])
  expect(after.document).toEqual(wsDoc)
})

it('a failure before the first copy settles does not strip user whitespace typed meanwhile', async () => {
  updateNativeChatComposerDraft(A, { text: 'please check' }, 'immediate')
  const root = chatRoot()
  const saving = Promise.withResolvers<void>()
  root.box(
    A,
    handleFor(async () => {
      await saving.promise
      return null
    })
  )
  const view = viewer(root.opener)
  let closing!: Promise<void>
  act(() => {
    closing = view.result.current.delivery.close()
  })
  await vi.waitFor(() => expect(view.result.current.editor.locked).toBe(true))
  updateNativeChatComposerDraft(A, { text: 'please check\n' }, 'immediate')
  await act(async () => {
    saving.resolve()
    await closing
  })
  expect(draft(A)).toEqual({ text: 'please check\n', ids: [] })
})

it('a later frame failure preserves user whitespace typed between frames', async () => {
  updateNativeChatComposerDraft(A, { text: 'please check' }, 'immediate')
  const root = chatRoot()
  let frameIndex = 0
  const frame2 = Promise.withResolvers<void>()
  const box = root.box(
    A,
    handleFor(async () => {
      if (++frameIndex === 1) {
        return land(box.element, 'marked-1')
      }
      await frame2.promise
      return null
    })
  )
  const twoFrames: NativeChatMediaNote[] = [
    { id: 'n1', number: 1, text: 'first', time: 1, mark: { kind: 'pin', x: 0.2, y: 0.2 } },
    { id: 'n2', number: 2, text: 'second', time: 2, mark: { kind: 'pin', x: 0.8, y: 0.8 } }
  ]
  const pending = attachNativeChatNotes({
    destination: { scopeKey: A, element: box.element },
    mediaName: 'clip.mp4',
    notes: twoFrames,
    frame: async () => ({ image: LOADED.image, ...LOADED.size })
  })
  await vi.waitFor(() => expect(frameIndex).toBe(2))
  updateNativeChatComposerDraft(
    A,
    { text: `${readNativeChatComposerDraft(A).text}\n` },
    'immediate'
  )
  frame2.resolve()
  await expect(pending).rejects.toThrow()
  expect(draft(A)).toEqual({ text: 'please check\n', ids: [] })
})

it('rollback after a later frame settles preserves user whitespace typed before that frame', async () => {
  updateNativeChatComposerDraft(A, { text: 'please check' }, 'immediate')
  const root = chatRoot()
  let frameIndex = 0
  const box = root.box(
    A,
    handleFor(async () => {
      if (++frameIndex === 1) {
        const id = land(box.element, 'marked-1')
        updateNativeChatComposerDraft(
          A,
          { text: `${readNativeChatComposerDraft(A).text}\n` },
          'immediate'
        )
        return id
      }
      return land(box.element, 'marked-2')
    })
  )
  const twoFrames: NativeChatMediaNote[] = [
    { id: 'n1', number: 1, text: 'first', time: 1, mark: { kind: 'pin', x: 0.2, y: 0.2 } },
    { id: 'n2', number: 2, text: 'second', time: 2, mark: { kind: 'pin', x: 0.8, y: 0.8 } }
  ]
  journal.refuse = true
  await expect(
    attachNativeChatNotes({
      destination: { scopeKey: A, element: box.element },
      mediaName: 'clip.mp4',
      notes: twoFrames,
      frame: async () => ({ image: LOADED.image, ...LOADED.size })
    })
  ).rejects.toThrow()
  expect(draft(A)).toEqual({ text: 'please check\n', ids: [] })
})
