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
import { attachNativeChatNotes, NativeChatNotesTooLargeError } from '../native-chat-notes-handoff'
import {
  NATIVE_CHAT_MEDIA_PREPARED_MAX_BYTES,
  nativeChatMediaBytesHeld,
  reserveNativeChatMediaBytes
} from '../native-chat-media-ledger'
import { nativeChatSentNotesNumberMax, type NativeChatMediaNote } from '../native-chat-media-notes'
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
    'attach demo-0_01s-notes.png',
    'attach demo-0_03s-notes.png'
  ])
  // Each attach carries its bytes, read ahead, so it starts at once.
  const [, generated] = attachGeneratedImage.mock.calls[0]!
  expect(generated?.png).toBeInstanceOf(Uint8Array)
})

it('writes one head, then each frame with its time and file name, as the files are named', async () => {
  const { destination } = chat()
  // A1 and A3 are on one frame, B2 on another in the same second.
  await attachNativeChatNotes({
    destination,
    mediaName: 'demo.mp4',
    notes: [note('a1', 1, 1.2, 'first'), note('b2', 2, 1.6, 'second'), note('a3', 3, 1.2, 'third')],
    frame
  })
  const { text, images } = readNativeChatComposerDraft(SCOPE)
  expect(images.map(({ path }) => path)).toEqual([
    '/demo-0_01.2s-notes.png',
    '/demo-0_01.6s-notes.png'
  ])
  // After the image references the message box puts in for each chip.
  expect(text.slice(text.indexOf('Notes on demo.mp4:'))).toBe(
    [
      'Notes on demo.mp4:',
      'At 0:01.2 (demo-0_01.2s-notes.png):',
      '1. first',
      '3. third',
      'At 0:01.6 (demo-0_01.6s-notes.png):',
      '2. second'
    ].join('\n')
  )
  // A later note on one of these frames, from the sent message, continues after them.
  expect(nativeChatSentNotesNumberMax(text)).toBe(3)
})

it('attaches and writes frames in time order, whatever order they were noted in', async () => {
  const { destination } = chat()
  await attachNativeChatNotes({
    destination,
    mediaName: 'demo.mp4',
    notes: [note('late', 1, 7.5, 'later frame'), note('early', 2, 2, 'earlier frame')],
    frame
  })
  expect(order.filter((step) => step.startsWith('attach'))).toEqual([
    'attach demo-0_02s-notes.png',
    'attach demo-0_07s-notes.png'
  ])
  const { text } = readNativeChatComposerDraft(SCOPE)
  expect(text.indexOf('At 0:02')).toBeLessThan(text.indexOf('At 0:07'))
})

it('frames within the same tenth read apart, in the text and the file names', async () => {
  const { destination } = chat()
  await attachNativeChatNotes({
    destination,
    mediaName: 'demo.mp4',
    notes: [note('a', 1, 1.201, 'a'), note('b', 2, 1.234, 'b')],
    frame
  })
  const { text, images } = readNativeChatComposerDraft(SCOPE)
  expect(text).toContain('At 0:01.20 (demo-0_01.20s-notes.png):\n1. a')
  expect(text).toContain('At 0:01.23 (demo-0_01.23s-notes.png):\n2. b')
  expect(images.map(({ path }) => path)).toEqual([
    '/demo-0_01.20s-notes.png',
    '/demo-0_01.23s-notes.png'
  ])
})

it('the same frame added again gets its own name, and its notes number on after the first', async () => {
  const { destination } = chat()
  await attachNativeChatNotes({
    destination,
    mediaName: 'demo.mp4',
    notes: [note('a', 1, 1.2, 'first pass')],
    frame
  })
  // A second viewer, opened before the first pass was added, numbered its note 1 too.
  await attachNativeChatNotes({
    destination,
    mediaName: 'demo.mp4',
    notes: [note('b', 1, 1.2, 'second pass')],
    frame
  })
  const { text, images } = readNativeChatComposerDraft(SCOPE)
  expect(images.map(({ path }) => path)).toEqual([
    '/demo-0_01s-notes.png',
    '/demo-0_01s-notes-2.png'
  ])
  expect(text).toContain('At 0:01 (demo-0_01s-notes.png):\n1. first pass')
  expect(text).toContain('At 0:01 (demo-0_01s-notes-2.png):\n2. second pass')
  expect(nativeChatSentNotesNumberMax(text)).toBe(2)
})

it('quotes the name the image was stored under when the host names it itself', async () => {
  const { destination, attachGeneratedImage } = chat()
  // A host that predates names saves the image under its own.
  attachGeneratedImage.mockImplementation(async () => {
    appendToNativeChatComposerDraft(SCOPE, {
      images: [{ id: 'chip-x', path: '/orca-paste-7.png' }]
    })
    insertImageReferences(SCOPE, null, ['chip-x'])
    return 'chip-x'
  })
  await attachNativeChatNotes({
    destination,
    mediaName: 'demo.mp4',
    notes: [note('a', 1, 1.2, 'first')],
    frame
  })
  const { text } = readNativeChatComposerDraft(SCOPE)
  expect(text).toContain('At 0:01 (orca-paste-7.png):\n1. first')
  // Numbering still goes on after it.
  expect(nativeChatSentNotesNumberMax(text)).toBe(1)
})

it('holds the drawn images in the window’s ledger only while the hand-off runs', async () => {
  const { destination, attachGeneratedImage } = chat()
  const during: number[] = []
  attachGeneratedImage.mockImplementationOnce(async () => {
    during.push(nativeChatMediaBytesHeld().prepared)
    return null
  })
  await expect(
    attachNativeChatNotes({
      destination,
      mediaName: 'demo.mp4',
      notes: [note('a', 1, 1), note('b', 2, 3)],
      frame
    })
  ).rejects.toThrow()
  // Both frames' PNGs were drawn and counted before the first attach, and are given back after.
  expect(during).toEqual([new Blob(['frame 1']).size + new Blob(['frame 3']).size])
  expect(nativeChatMediaBytesHeld().prepared).toBe(0)
})

it('refuses a hand-off whose drawn images the window has no room for, adding nothing', async () => {
  const { destination, attachGeneratedImage } = chat()
  const release = reserveNativeChatMediaBytes('prepared', NATIVE_CHAT_MEDIA_PREPARED_MAX_BYTES)
  try {
    await expect(
      attachNativeChatNotes({
        destination,
        mediaName: 'demo.mp4',
        notes: [note('a', 1, 1)],
        frame
      })
    ).rejects.toBeInstanceOf(NativeChatNotesTooLargeError)
  } finally {
    release?.()
  }
  expect(attachGeneratedImage).not.toHaveBeenCalled()
  expect(readNativeChatComposerDraft(SCOPE)).toMatchObject({ text: '', images: [] })
  expect(nativeChatMediaBytesHeld().prepared).toBe(0)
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

it('a blocked Close offers Copy notes beside Discard, so the notes can leave with the user', async () => {
  const { opener } = chat('command')
  const written: string[] = []
  Object.assign(window, {
    api: { ui: { writeClipboardText: async (text: string) => void written.push(text) } }
  })
  const onOpenChange = vi.fn()
  const viewer = renderHook(() => {
    const editor = useNativeChatNotesEditor({
      notes: [note('b', 1, 3, 'later'), note('a', 2, 1.5, 'earlier')]
    })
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
  const status = viewer.result.current.editor.status
  expect(status?.kind === 'error' && status.copy).toBeTruthy()
  await act(async () => {
    if (status?.kind === 'error') {
      status.copy?.()
    }
    await vi.waitFor(() => expect(written).toHaveLength(1))
  })
  // The same words Close would have added, frames in time order.
  expect(written[0]).toBe(
    'Notes on demo.mp4:\nAt 0:01 (demo-0_01s-notes.png):\n2. earlier\nAt 0:03 (demo-0_03s-notes.png):\n1. later'
  )
  // Still open, nothing in the message box, and Discard still there.
  expect(onOpenChange).not.toHaveBeenCalled()
  expect(readNativeChatComposerDraft(SCOPE)).toMatchObject({ text: '', images: [] })
  const after = viewer.result.current.editor.status
  expect(after?.kind === 'error' && after.discard).toBeTruthy()
  expect(after?.kind === 'error' && after.message).toContain('Notes copied')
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
