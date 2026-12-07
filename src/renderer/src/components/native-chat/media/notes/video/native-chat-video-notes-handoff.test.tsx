// @vitest-environment happy-dom
// Video notes go to the message box through the image hand-off: one marked frame per noted time,
// all drawn before the first goes in, each saved under its time, with one notes text after them.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from '../../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../../drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '../../../drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../../drafts/native-chat-composer-draft-storage'
import { registerNativeChatComposerDestination } from '../../../composer/focus/native-chat-composer-destination'
import type {
  NativeChatComposerHandle,
  NativeChatGeneratedImageBytes
} from '../../../composer/native-chat-composer-types'
import { insertImageReferences } from '../../../composer/editor/native-chat-composer-image-references'
import { attachNativeChatNotes } from '../native-chat-notes-handoff'
import type { NativeChatMediaNote } from '../native-chat-media-notes'
import { useNativeChatNotesEditor } from '../use-native-chat-notes-editor'
import { useNativeChatNotesDelivery } from '../use-native-chat-notes-delivery'
import { resetNativeChatNotesNoticesForTests } from '../native-chat-notes-notice'

const order = vi.hoisted((): string[] => [])
vi.mock('../native-chat-media-notes-draw', () => ({
  drawNativeChatNotesImage: async (
    _source: unknown,
    _size: unknown,
    notes: readonly NativeChatMediaNote[]
  ) => {
    order.push(`draw ${notes[0]?.time}`)
    return new Blob([`frame ${notes[0]?.time}`], { type: 'image/png' })
  }
}))

const SCOPE = 'agent-session:video-handoff'
const note = (id: string, number: number, time: number, text = id): NativeChatMediaNote => ({
  id,
  number,
  text,
  time,
  mark: { kind: 'pin', x: 0.5, y: 0.5 }
})
const frame = vi.fn(async (time: number | undefined) => {
  order.push(`frame ${time}`)
  return { image: new Image(), width: 640, height: 360, release: () => order.push('release') }
})

type Attach = Mock<
  (image: Blob, generated?: NativeChatGeneratedImageBytes) => Promise<string | null>
>

function chat(blocked: ReturnType<NonNullable<NativeChatComposerHandle['notesBlocked']>> = null) {
  const root = document.createElement('div')
  root.dataset.nativeChatRoot = 'true'
  const element = document.createElement('div')
  element.dataset.nativeChatComposerScope = SCOPE
  const opener = document.createElement('button')
  root.append(element, opener)
  document.body.append(root)
  let next = 0
  const attachGeneratedImage: Attach = vi.fn(async (_image, generated) => {
    order.push(`attach ${generated?.fileName}`)
    const id = `chip-${(next += 1)}`
    appendToNativeChatComposerDraft(SCOPE, { images: [{ id, path: `/${generated?.fileName}` }] })
    insertImageReferences(SCOPE, null, [id])
    return id
  })
  const handle: NativeChatComposerHandle = {
    insertAgentReferences: () => false,
    focus: () => true,
    insertTypedText: () => false,
    acceptsText: () => true,
    appendText: () => {},
    handlePasteEvent: () => {},
    pasteFromClipboard: () => {},
    contains: () => false,
    notesBlocked: () => blocked,
    attachGeneratedImage
  }
  registerNativeChatComposerDestination(element, { current: handle }, true, SCOPE)
  return { destination: { scopeKey: SCOPE, element }, attachGeneratedImage, opener }
}

beforeEach(async () => {
  order.length = 0
  frame.mockClear()
  localStorage.clear()
  clearNativeChatComposerDraftsForTests()
  resetNativeChatNotesNoticesForTests()
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  await hydrateNativeChatComposerDrafts()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it('draws every frame before the first attach, then attaches them back to back', async () => {
  const { destination, attachGeneratedImage } = chat()
  await attachNativeChatNotes({
    destination,
    mediaName: 'demo.mp4',
    notes: [note('a', 1, 1.2), note('b', 2, 3), note('c', 3, 1.2)],
    frame
  })
  expect(order).toEqual([
    'frame 1.2',
    'draw 1.2',
    'release',
    'frame 3',
    'draw 3',
    'release',
    'attach demo-1_20s-notes.png',
    'attach demo-3_00s-notes.png'
  ])
  // Each attach carries its bytes, read ahead, so it starts at once.
  const [, generated] = attachGeneratedImage.mock.calls[0]!
  expect(generated?.png).toBeInstanceOf(Uint8Array)
})

it('gives frames in the same second tenths, across the whole video, in the order notes were made', async () => {
  const { destination } = chat()
  // A1 and A3 are on one frame, B2 on another in the same second.
  await attachNativeChatNotes({
    destination,
    mediaName: 'demo.mp4',
    notes: [note('a1', 1, 1.2, 'first'), note('b2', 2, 1.6, 'second'), note('a3', 3, 1.2, 'third')],
    frame
  })
  const { text, images } = readNativeChatComposerDraft(SCOPE)
  expect(images.map(({ path }) => path)).toEqual(['/demo-1_20s-notes.png', '/demo-1_60s-notes.png'])
  expect(text).toContain(
    'Notes on demo.mp4 at 0:01.2 (numbered marks in the attached image):\n1. first\n3. third'
  )
  expect(text).toContain(
    'Notes on demo.mp4 at 0:01.6 (numbered marks in the attached image):\n2. second'
  )
  expect(text.indexOf('0:01.2')).toBeLessThan(text.indexOf('0:01.6'))
})

it('a frame that fails to draw attaches nothing at all', async () => {
  const { destination, attachGeneratedImage } = chat()
  const failing = vi.fn(async (time: number | undefined) => {
    if (time === 3) {
      throw new Error('The video frame for these notes is not held')
    }
    return frame(time)
  })
  await expect(
    attachNativeChatNotes({
      destination,
      mediaName: 'demo.mp4',
      notes: [note('a', 1, 1), note('b', 2, 3)],
      frame: failing
    })
  ).rejects.toThrow('not held')
  expect(attachGeneratedImage).not.toHaveBeenCalled()
  expect(readNativeChatComposerDraft(SCOPE)).toMatchObject({ text: '', images: [] })
})

it('a message box holding a command takes no video notes: Close says why and the draft is unchanged', async () => {
  const { attachGeneratedImage, opener } = chat('command')
  const onOpenChange = vi.fn()
  const viewer = renderHook(() => {
    const editor = useNativeChatNotesEditor({ notes: [note('a', 1, 2)] })
    const delivery = useNativeChatNotesDelivery({
      opener: { current: opener },
      loaded: { size: { width: 640, height: 360 }, frame },
      editor,
      title: 'demo.mp4',
      onOpenChange,
      showPanel: () => {},
      onRestored: () => {}
    })
    return { editor, delivery }
  })
  await act(async () => viewer.result.current.delivery.close())
  expect(viewer.result.current.editor.status).toMatchObject({ kind: 'error' })
  expect(onOpenChange).not.toHaveBeenCalled()
  expect(attachGeneratedImage).not.toHaveBeenCalled()
  expect(frame).not.toHaveBeenCalled()
  expect(readNativeChatComposerDraft(SCOPE)).toMatchObject({ text: '', images: [] })
})

it('Open in editor goes through Close: notes are added first, then the editor opens', async () => {
  const { opener } = chat()
  const onOpenChange = vi.fn()
  const openInEditor = vi.fn()
  const viewer = renderHook(() => {
    const editor = useNativeChatNotesEditor({ notes: [note('a', 1, 2)] })
    return useNativeChatNotesDelivery({
      opener: { current: opener },
      loaded: { size: { width: 640, height: 360 }, frame },
      editor,
      title: 'demo.mp4',
      onOpenChange,
      showPanel: () => {},
      onRestored: () => {}
    })
  })
  await act(async () => viewer.result.current.close(openInEditor))
  expect(readNativeChatComposerDraft(SCOPE).images).toHaveLength(1)
  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(openInEditor).toHaveBeenCalledTimes(1)
})

it('Open in editor with a blocked message box stays open; Discard then goes to the editor', async () => {
  const { opener } = chat('command')
  const openInEditor = vi.fn()
  const onOpenChange = vi.fn()
  const viewer = renderHook(() => {
    const editor = useNativeChatNotesEditor({ notes: [note('a', 1, 2)] })
    const delivery = useNativeChatNotesDelivery({
      opener: { current: opener },
      loaded: { size: { width: 640, height: 360 }, frame },
      editor,
      title: 'demo.mp4',
      onOpenChange,
      showPanel: () => {},
      onRestored: () => {}
    })
    return { editor, delivery }
  })
  await act(async () => viewer.result.current.delivery.close(openInEditor))
  expect(openInEditor).not.toHaveBeenCalled()
  const status = viewer.result.current.editor.status
  expect(status?.kind === 'error' && status.discard).toBeTruthy()
  act(() => (status?.kind === 'error' ? status.discard?.() : undefined))
  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(openInEditor).toHaveBeenCalledTimes(1)
})

it('Open in editor asked while Close is adding the notes opens the editor once they are added', async () => {
  const { opener } = chat()
  const onOpenChange = vi.fn()
  const openInEditor = vi.fn()
  let draw!: () => void
  const drawn = new Promise<void>((resolve) => (draw = resolve))
  const slow = vi.fn(async (time: number | undefined) => {
    await drawn
    return frame(time)
  })
  const viewer = renderHook(() => {
    const editor = useNativeChatNotesEditor({ notes: [note('a', 1, 2)] })
    return useNativeChatNotesDelivery({
      opener: { current: opener },
      loaded: { size: { width: 640, height: 360 }, frame: slow },
      editor,
      title: 'demo.mp4',
      onOpenChange,
      showPanel: () => {},
      onRestored: () => {}
    })
  })
  let closing!: Promise<void>
  act(() => {
    closing = viewer.result.current.close()
  })
  await vi.waitFor(() => expect(slow).toHaveBeenCalled())
  // Open in editor, then × again, while the first Close is still adding the notes.
  await act(async () => {
    await viewer.result.current.close(openInEditor)
    await viewer.result.current.close()
  })
  expect(openInEditor).not.toHaveBeenCalled()
  await act(async () => {
    draw()
    await closing
  })
  expect(readNativeChatComposerDraft(SCOPE).images).toHaveLength(1)
  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(openInEditor).toHaveBeenCalledTimes(1)
})
