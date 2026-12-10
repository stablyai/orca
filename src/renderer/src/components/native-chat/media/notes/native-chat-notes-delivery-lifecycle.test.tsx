// @vitest-environment happy-dom
// The viewer's hand-off through its real delivery hook: on Close the marked copy and the numbered
// notes go into the message box as an ordinary image and ordinary text, and when the message box
// can't take them the viewer says why and offers Discard.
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
import { takeOutNativeChatNotesHandOff } from './native-chat-notes-handoff'
import {
  resetNativeChatNotesNoticesForTests,
  useNativeChatNotesNotice
} from './native-chat-notes-notice'
import type { NativeChatMediaNote } from './native-chat-media-notes'
import type * as DraftJournal from '../../drafts/native-chat-composer-draft-journal'
import { promptTextContent } from '../../composer/editor/native-chat-prompt-document-text'

// The draft journal, refusing an addition when a test says so (storage full).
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

const SCOPE = 'agent-session:delivery'
const NOTES_TEXT = 'Notes on a.png (numbered marks in the attached image):\n1. look here'
const NOTES: NativeChatMediaNote[] = [
  { id: 'n1', number: 1, text: 'look here', mark: { kind: 'pin', x: 0.5, y: 0.5 } }
]
const IMAGE = new Image()
const LOADED = {
  size: { width: 10, height: 10 },
  frame: async () => ({ image: IMAGE, width: 10, height: 10 })
}
const noop = (): void => {}
const draft = () => {
  const { text, images } = readNativeChatComposerDraft(SCOPE)
  return { text, ids: images.map(({ id }) => id) }
}

type Handle = NativeChatComposerHandle & {
  attachGeneratedImage: Mock<(image: Blob) => Promise<string | null>>
}

/** A chat whose message box attaches the marked copy as it does (the image, then its chip), or
 *  takes no image when `attach` says so. */
function chat(
  options: {
    attach?: () => Promise<string | null>
    blocked?: ReturnType<NonNullable<NativeChatComposerHandle['notesBlocked']>>
  } = {}
): {
  handle: Handle
  handleRef: { current: Handle }
  opener: { current: Element | null }
  box: HTMLElement
  unregister: () => void
} {
  const root = document.createElement('div')
  root.dataset.nativeChatRoot = 'true'
  const box = document.createElement('div')
  box.dataset.nativeChatComposerScope = SCOPE
  const tile = document.createElement('button')
  root.append(box, tile)
  document.body.append(root)
  const handle: Handle = {
    insertAgentReferences: () => false,
    focus: () => true,
    insertTypedText: () => false,
    acceptsText: () => true,
    appendText: noop,
    appendQuote: noop,
    handlePasteEvent: noop,
    pasteFromClipboard: noop,
    contains: () => false,
    notesBlocked: () => options.blocked ?? null,
    attachGeneratedImage: vi.fn(
      options.attach ??
        (async () => {
          appendToNativeChatComposerDraft(SCOPE, { images: [{ id: 'marked', path: '/m.png' }] })
          insertImageReferences(SCOPE, null, ['marked'])
          return 'marked'
        })
    )
  }
  const handleRef = { current: handle }
  const unregister = registerNativeChatComposerDestination(box, handleRef, true, SCOPE)
  return { handle, handleRef, opener: { current: tile }, box, unregister }
}

function viewer(
  opener: { current: Element | null },
  onOpenChange: (open: boolean) => void,
  notes: readonly NativeChatMediaNote[] = NOTES
) {
  return renderHook(() => {
    const editor = useNativeChatNotesEditor({ notes })
    const delivery = useNativeChatNotesDelivery({
      opener,
      loaded: LOADED,
      editor,
      title: 'a.png',
      onOpenChange,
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
})
afterEach(() => {
  journal.refuse = false
  document.body.replaceChildren()
})

it('Close puts the marked copy and the numbered notes in the message box, to send from there', async () => {
  updateNativeChatComposerDraft(SCOPE, { text: 'please check' }, 'immediate')
  const { opener } = chat()
  const onOpenChange = vi.fn()
  const view = viewer(opener, onOpenChange)
  await act(async () => {
    await view.result.current.delivery.close()
  })
  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(draft()).toEqual({
    text: `please check\n\n[Image](orca-image:marked)\n\n${NOTES_TEXT}`,
    ids: ['marked']
  })
})

it('notes closed while their viewer’s row scrolls away are added once', async () => {
  const attach = Promise.withResolvers<string | null>()
  const { handle, opener } = chat({ attach: () => attach.promise })
  const view = viewer(opener, vi.fn())
  let closing!: Promise<void>
  act(() => {
    closing = view.result.current.delivery.close()
  })
  await vi.waitFor(() => expect(handle.attachGeneratedImage).toHaveBeenCalledTimes(1), {
    timeout: 10_000
  })
  // The message row unmounts mid-Close, taking the viewer with it.
  view.unmount()
  await act(async () => {
    appendToNativeChatComposerDraft(SCOPE, { images: [{ id: 'marked', path: '/m.png' }] })
    attach.resolve('marked')
    await closing
  })
  expect(handle.attachGeneratedImage).toHaveBeenCalledTimes(1)
  expect(draft()).toEqual({ text: NOTES_TEXT, ids: ['marked'] })
})

it('Close while the message box holds a command says why, adds nothing, and offers Discard', async () => {
  const { handle, opener } = chat({ blocked: 'command' })
  const onOpenChange = vi.fn()
  const view = viewer(opener, onOpenChange)
  await act(async () => {
    await view.result.current.delivery.close()
  })
  expect(onOpenChange).not.toHaveBeenCalled()
  expect(handle.attachGeneratedImage).not.toHaveBeenCalled()
  expect(draft()).toEqual({ text: '', ids: [] })
  const status = view.result.current.editor.status
  expect(status?.kind === 'error' && status.message).toBe('Message box has a command.')
  act(() => {
    if (status?.kind === 'error') {
      status.discard?.()
    }
  })
  expect(onOpenChange).toHaveBeenCalledWith(false)
})

it('a message box that takes no image adds no notes text, keeps the notes here and offers Discard', async () => {
  const { opener } = chat({ attach: async () => null })
  const onOpenChange = vi.fn()
  const view = viewer(opener, onOpenChange)
  await act(async () => {
    await view.result.current.delivery.close()
  })
  expect(onOpenChange).not.toHaveBeenCalled()
  expect(draft()).toEqual({ text: '', ids: [] })
  expect(view.result.current.editor.notes).toHaveLength(1)
  const status = view.result.current.editor.status
  expect(status?.kind === 'error' && Boolean(status.discard)).toBe(true)
})

it('typing while the marked image is prepared keeps the typing', async () => {
  const { opener } = chat({
    attach: async () => {
      updateNativeChatComposerDraft(SCOPE, { text: 'typed meanwhile' }, 'immediate')
      appendToNativeChatComposerDraft(SCOPE, { images: [{ id: 'marked', path: '/m.png' }] })
      insertImageReferences(SCOPE, null, ['marked'])
      return 'marked'
    }
  })
  const view = viewer(opener, vi.fn())
  await act(async () => {
    await view.result.current.delivery.close()
  })
  expect(draft().text.startsWith('typed meanwhile')).toBe(true)
  expect(draft().text).toContain(NOTES_TEXT)
})

it('Close hands the notes to the message box as it is now, after it remounted for the same draft', async () => {
  const first = chat()
  const view = viewer(first.opener, vi.fn())
  // The message box unmounts (e.g. a prompt hides the structured dock composer) and remounts for
  // the same draft with a new DOM element and handle.
  const root = first.opener.current?.parentElement
  first.unregister()
  first.box.remove()
  const box = document.createElement('div')
  box.dataset.nativeChatComposerScope = SCOPE
  root?.prepend(box)
  const remounted: Handle = {
    ...first.handle,
    attachGeneratedImage: vi.fn(async () => {
      appendToNativeChatComposerDraft(SCOPE, { images: [{ id: 'marked', path: '/m.png' }] })
      insertImageReferences(SCOPE, null, ['marked'])
      return 'marked'
    })
  }
  registerNativeChatComposerDestination(box, { current: remounted }, true, SCOPE)
  await act(async () => {
    await view.result.current.delivery.close()
  })
  expect(first.handle.attachGeneratedImage).not.toHaveBeenCalled()
  expect(remounted.attachGeneratedImage).toHaveBeenCalledTimes(1)
  expect(draft()).toEqual({
    text: `[Image](orca-image:marked)\n\n${NOTES_TEXT}`,
    ids: ['marked']
  })
})

it('notes of a viewer whose message row goes away without Close still reach the message box', async () => {
  const { handle, opener } = chat()
  const view = viewer(opener, vi.fn())
  // The row unmounts (scrolled out, or replaced as output arrives) with the viewer open.
  view.unmount()
  await vi.waitFor(() => expect(handle.attachGeneratedImage).toHaveBeenCalledTimes(1), {
    timeout: 10_000
  })
  await vi.waitFor(() => expect(draft().text).toContain(NOTES_TEXT), { timeout: 10_000 })
  expect(draft().ids).toEqual(['marked'])
})

it('notes of a viewer that goes away while the message box can’t take them say so there', async () => {
  const { handle, opener } = chat({ blocked: 'command' })
  const view = viewer(opener, vi.fn())
  const line = renderHook(() => useNativeChatNotesNotice(SCOPE))
  view.unmount()
  await vi.waitFor(() => expect(line.result.current?.text).toBe('Notes on a.png weren’t added.'))
  expect(handle.attachGeneratedImage).not.toHaveBeenCalled()
})

it('a note still being typed when its viewer goes away reaches the message box too', async () => {
  const { handle, opener } = chat()
  const view = viewer(opener, vi.fn(), [])
  act(() => {
    view.result.current.editor.place({ kind: 'pin', x: 0.5, y: 0.5 })
  })
  act(() => view.result.current.editor.setDraftText('look here'))
  // Nothing added yet: the note is only typed.
  expect(view.result.current.editor.notes).toEqual([])
  view.unmount()
  await vi.waitFor(() => expect(handle.attachGeneratedImage).toHaveBeenCalledTimes(1), {
    timeout: 10_000
  })
  await vi.waitFor(() => expect(draft().text).toContain(NOTES_TEXT), { timeout: 10_000 })
})

it('a changed note not yet saved goes with its viewer as changed', async () => {
  const { opener } = chat()
  const view = viewer(opener, vi.fn())
  act(() => {
    view.result.current.editor.open('n1')
  })
  act(() => view.result.current.editor.setDraftText('look there'))
  view.unmount()
  await vi.waitFor(() => expect(draft().text).toContain('1. look there'), { timeout: 10_000 })
  expect(draft().text).not.toContain('look here')
})

it('notes of a viewer that goes away after its message box remounted for the same draft reach the new box', async () => {
  const first = chat()
  const view = viewer(first.opener, vi.fn())
  const root = first.opener.current?.parentElement
  first.unregister()
  first.box.remove()
  const box = document.createElement('div')
  box.dataset.nativeChatComposerScope = SCOPE
  root?.prepend(box)
  const remounted: Handle = {
    ...first.handle,
    attachGeneratedImage: vi.fn(first.handle.attachGeneratedImage)
  }
  registerNativeChatComposerDestination(box, { current: remounted }, true, SCOPE)
  // The row (and the viewer's opener with it) goes too.
  first.opener.current?.remove()
  view.unmount()
  await vi.waitFor(() => expect(remounted.attachGeneratedImage).toHaveBeenCalledTimes(1), {
    timeout: 10_000
  })
  await vi.waitFor(() => expect(draft().text).toContain(NOTES_TEXT), { timeout: 10_000 })
  expect(draft().ids).toEqual(['marked'])
})

it('a hand-off that fails after its viewer went says so in the message box', async () => {
  const attach = Promise.withResolvers<string | null>()
  const { opener } = chat({ attach: () => attach.promise })
  const view = viewer(opener, vi.fn())
  const line = renderHook(() => useNativeChatNotesNotice(SCOPE))
  let closing!: Promise<void>
  act(() => {
    closing = view.result.current.delivery.close()
  })
  view.unmount()
  await act(async () => {
    attach.resolve(null)
    await closing
  })
  await vi.waitFor(() => expect(line.result.current?.text).toBe('Notes on a.png weren’t added.'))
  expect(draft()).toEqual({ text: '', ids: [] })
})

/** An attach that marks each copy with its own id, as the message box does. */
function attachEach(): () => Promise<string | null> {
  let count = 0
  return async () => {
    const id = `marked-${++count}`
    appendToNativeChatComposerDraft(SCOPE, { images: [{ id, path: `/m${count}.png` }] })
    insertImageReferences(SCOPE, null, [id])
    return id
  }
}

it('a held image filled in while the marked image was prepared keeps its fill', async () => {
  updateNativeChatComposerDraft(
    SCOPE,
    { text: 'please check', images: [{ id: 'held', path: '' }] },
    'immediate'
  )
  const { opener } = chat({
    attach: async () => {
      // The user's own image, still on its way when the hand-off began, lands under its id.
      updateNativeChatComposerDraft(
        SCOPE,
        { images: [{ id: 'held', path: '/shot.png' }] },
        'immediate'
      )
      return attachEach()()
    }
  })
  const view = viewer(opener, vi.fn())
  await act(async () => {
    await view.result.current.delivery.close()
  })
  expect(draft().ids).toEqual(['held', 'marked-1'])
  expect(readNativeChatComposerDraft(SCOPE).images[0]).toEqual({ id: 'held', path: '/shot.png' })
})

it('notes taken back after an edit to the message’s document while the image was prepared keep that edit', async () => {
  updateNativeChatComposerDraft(
    SCOPE,
    { text: 'please check', document: promptTextContent('please check') },
    'immediate'
  )
  const bold = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'please check', marks: [{ type: 'bold' }] }]
      }
    ]
  }
  const { opener } = chat({
    attach: async () => {
      // Same words, a different document: only the editor's own structure changed.
      updateNativeChatComposerDraft(SCOPE, { text: 'please check', document: bold }, 'immediate')
      return attachEach()()
    }
  })
  const view = viewer(opener, vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // The notes text can't be saved with the message, so the hand-off takes back what it added.
  journal.refuse = true
  await act(async () => {
    await view.result.current.delivery.close()
  })
  const after = readNativeChatComposerDraft(SCOPE)
  expect(after.text).toBe('please check')
  expect(after.images).toEqual([])
  expect(after.document?.content?.[0]?.content?.[0]?.marks).toEqual([{ type: 'bold' }])
})

it('the same notes added twice each keep their text beside their image', async () => {
  // A message box whose images aren't referenced in its words (a terminal-backed chat's): the
  // message already ends in the same notes text when the second copy's notes go in.
  let count = 0
  const { opener } = chat({
    attach: async () => {
      const id = `marked-${++count}`
      appendToNativeChatComposerDraft(SCOPE, { images: [{ id, path: `/m${count}.png` }] })
      return id
    }
  })
  for (let round = 0; round < 2; round++) {
    const view = viewer(opener, vi.fn())
    await act(async () => {
      await view.result.current.delivery.close()
    })
    view.unmount()
  }
  expect(draft().ids).toEqual(['marked-1', 'marked-2'])
  expect(draft().text).toBe(`${NOTES_TEXT}\n\n${NOTES_TEXT}`)
})

it('notes whose text can’t be saved with the message stay in the viewer, and the message is as it was', async () => {
  updateNativeChatComposerDraft(SCOPE, { text: 'please check' }, 'immediate')
  const { opener } = chat()
  const onOpenChange = vi.fn()
  const view = viewer(opener, onOpenChange)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // The draft journal refuses the addition (storage full).
  journal.refuse = true
  await act(async () => {
    await view.result.current.delivery.close()
  })
  expect(onOpenChange).not.toHaveBeenCalled()
  const { status } = view.result.current.editor
  expect(status?.kind === 'error' && status.message).toBe('Couldn’t add the marked image.')
  expect(view.result.current.editor.notes).toHaveLength(1)
  expect(draft()).toEqual({ text: 'please check', ids: [] })
})

it('a message box that stops taking notes while the image is prepared keeps nothing of them', async () => {
  updateNativeChatComposerDraft(SCOPE, { text: 'please check' }, 'immediate')
  let blocked: 'goal' | null = null
  const attach = attachEach()
  const { handle, opener } = chat({
    attach: async () => {
      const id = await attach()
      blocked = 'goal'
      return id
    }
  })
  handle.notesBlocked = () => blocked
  const view = viewer(opener, vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await act(async () => {
    await view.result.current.delivery.close()
  })
  const { status } = view.result.current.editor
  expect(status?.kind === 'error' && status.message).toBe('Goals can’t include images.')
  expect(status?.kind === 'error' && status.discard).toBeTypeOf('function')
  expect(draft()).toEqual({ text: 'please check', ids: [] })
})

it('a chat that takes no images says so on Close, and adds nothing', async () => {
  const { handle, opener } = chat({ blocked: 'images' })
  const view = viewer(opener, vi.fn())
  await act(async () => {
    await view.result.current.delivery.close()
  })
  const { status } = view.result.current.editor
  expect(status?.kind === 'error' && status.message).toBe('This chat takes no images.')
  expect(handle.attachGeneratedImage).not.toHaveBeenCalled()
  expect(draft()).toEqual({ text: '', ids: [] })
})

it('the line saying a gone viewer’s notes weren’t added stays until it is dismissed', async () => {
  chat({ blocked: 'command' })
  const opener = { current: document.querySelector('button') }
  const view = viewer(opener, vi.fn())
  const line = renderHook(() => useNativeChatNotesNotice(SCOPE))
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  try {
    view.unmount()
    await vi.waitFor(() => expect(line.result.current?.text).toBe('Notes on a.png weren’t added.'))
    act(() => vi.advanceTimersByTime(60_000))
    expect(line.result.current?.text).toBe('Notes on a.png weren’t added.')
    act(() => line.result.current?.onDismiss?.())
    expect(line.result.current).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('a chat that stops taking images while the copy is saved says so, not that the image failed', async () => {
  let blocked: 'images' | null = null
  const { handle, opener } = chat({
    attach: async () => {
      blocked = 'images'
      return null
    }
  })
  handle.notesBlocked = () => blocked
  const view = viewer(opener, vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await act(async () => {
    await view.result.current.delivery.close()
  })
  const { status } = view.result.current.editor
  expect(status?.kind === 'error' && status.message).toBe('This chat takes no images.')
  expect(draft()).toEqual({ text: '', ids: [] })
})

it('notes taken back leave a message that ended in a line break as it was', async () => {
  updateNativeChatComposerDraft(SCOPE, { text: 'please check\n' }, 'immediate')
  const { opener } = chat()
  const view = viewer(opener, vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  journal.refuse = true
  await act(async () => {
    await view.result.current.delivery.close()
  })
  expect(draft()).toEqual({ text: 'please check\n', ids: [] })
})

it('taking a hand-off back also takes a line break the message box put after its notes', () => {
  updateNativeChatComposerDraft(SCOPE, { text: 'please check' }, 'immediate')
  appendToNativeChatComposerDraft(SCOPE, { images: [{ id: 'marked', path: '/m.png' }] })
  insertImageReferences(SCOPE, null, ['marked'])
  appendToNativeChatComposerDraft(SCOPE, { text: NOTES_TEXT }, undefined, undefined, true)
  const { text } = readNativeChatComposerDraft(SCOPE)
  updateNativeChatComposerDraft(SCOPE, { text: `${text}\n` }, 'immediate')
  takeOutNativeChatNotesHandOff(SCOPE, { ids: ['marked'], text: NOTES_TEXT }, 'please check')
  expect(draft()).toEqual({ text: 'please check', ids: [] })
})

/** Close with the marked copy held while it is saved; `meanwhile` changes the chat before it lands. */
async function closeWhileSaving(
  meanwhile: (box: { box: HTMLElement; unregister: () => void }) => void
): Promise<{ view: ReturnType<typeof viewer>; onOpenChange: Mock }> {
  updateNativeChatComposerDraft(SCOPE, { text: 'please check' }, 'immediate')
  const saved = Promise.withResolvers<string | null>()
  const opened = chat({
    attach: async () => {
      const id = await saved.promise
      // The saved copy lands in the draft, as the message box's own paste would put it.
      appendToNativeChatComposerDraft(SCOPE, { images: [{ id: 'marked', path: '/m.png' }] })
      insertImageReferences(SCOPE, null, ['marked'])
      return id
    }
  })
  const onOpenChange = vi.fn()
  const view = viewer(opened.opener, onOpenChange)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let closing!: Promise<void>
  act(() => {
    closing = view.result.current.delivery.close()
  })
  await vi.waitFor(() => expect(opened.handle.attachGeneratedImage).toHaveBeenCalledTimes(1), {
    timeout: 10_000
  })
  meanwhile(opened)
  await act(async () => {
    saved.resolve('marked')
    await closing
  })
  return { view, onOpenChange }
}

function expectRefused(view: ReturnType<typeof viewer>, onOpenChange: Mock, message: string): void {
  expect(onOpenChange).not.toHaveBeenCalled()
  const { status } = view.result.current.editor
  expect(status?.kind === 'error' && status.message).toBe(message)
  expect(status?.kind === 'error' && status.discard).toBeTypeOf('function')
  expect(view.result.current.editor.notes).toHaveLength(1)
  expect(draft()).toEqual({ text: 'please check', ids: [] })
}

it('a message box that unmounts while the marked copy is saved keeps nothing, and Close says so', async () => {
  const { view, onOpenChange } = await closeWhileSaving(({ box, unregister }) => {
    unregister()
    box.remove()
  })
  expectRefused(view, onOpenChange, 'No message box to add notes to.')
})

it('a message box replaced by one that can’t take notes while the copy is saved keeps nothing', async () => {
  const { view, onOpenChange } = await closeWhileSaving(({ box, unregister }) => {
    // The chat shows another message box in its place, one setting a goal.
    unregister()
    const next = document.createElement('div')
    next.dataset.nativeChatComposerScope = SCOPE
    box.replaceWith(next)
    const { handle } = chat({ blocked: 'goal' })
    registerNativeChatComposerDestination(next, { current: handle }, true, SCOPE)
  })
  expectRefused(view, onOpenChange, 'No message box to add notes to.')
})

it('a message box whose pane goes inert while the copy is saved keeps nothing', async () => {
  const { view, onOpenChange } = await closeWhileSaving(({ box }) => {
    // A question card takes over the pane: the message box stays mounted but can't be used.
    box.parentElement?.setAttribute('inert', '')
  })
  expectRefused(view, onOpenChange, 'No message box to add notes to.')
})

it('Copy notes that lands after a note was placed doesn’t bring back "copied" and its Discard', async () => {
  const write = Promise.withResolvers<void>()
  vi.stubGlobal('api', { ui: { writeClipboardText: () => write.promise } })
  try {
    const { opener } = chat({ blocked: 'command' })
    const view = viewer(opener, vi.fn())
    await act(async () => {
      await view.result.current.delivery.close()
    })
    const status = view.result.current.editor.status
    act(() => {
      if (status?.kind === 'error') {
        status.copy?.()
      }
    })
    // A new note goes down while the clipboard is still being written: the line it cleared stays
    // cleared, and Discard isn't offered for notes the clipboard doesn't hold.
    act(() => {
      view.result.current.editor.place({ kind: 'pin', x: 0.2, y: 0.2 })
    })
    act(() => view.result.current.editor.setDraftText('new words'))
    await act(async () => {
      write.resolve()
      await write.promise
    })
    expect(view.result.current.editor.status).toBeNull()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('Copy notes that lands after the open note was typed in doesn’t say they were copied', async () => {
  const write = Promise.withResolvers<void>()
  vi.stubGlobal('api', { ui: { writeClipboardText: () => write.promise } })
  try {
    const { opener } = chat({ blocked: 'command' })
    const view = viewer(opener, vi.fn())
    await act(async () => {
      await view.result.current.delivery.close()
    })
    const status = view.result.current.editor.status
    act(() => {
      if (status?.kind === 'error') {
        status.copy?.()
      }
    })
    act(() => {
      view.result.current.editor.open('n1')
    })
    act(() => view.result.current.editor.setDraftText('look over there'))
    await act(async () => {
      write.resolve()
      await write.promise
    })
    expect(view.result.current.editor.status).toBe(status)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('Copy notes says they were copied when nothing changed meanwhile', async () => {
  vi.stubGlobal('api', { ui: { writeClipboardText: async () => {} } })
  try {
    const { opener } = chat({ blocked: 'command' })
    const view = viewer(opener, vi.fn())
    await act(async () => {
      await view.result.current.delivery.close()
    })
    const status = view.result.current.editor.status
    await act(async () => {
      if (status?.kind === 'error') {
        status.copy?.()
      }
      await Promise.resolve()
    })
    const copied = view.result.current.editor.status
    expect(copied?.kind === 'error' && copied.message).toMatch(/^Notes copied/)
    expect(copied?.kind === 'error' && Boolean(copied.discard)).toBe(true)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('Keep editing on the question Open in editor raised drops the trip to the editor', async () => {
  const { opener } = chat({ blocked: 'command' })
  const onOpenChange = vi.fn()
  const view = viewer(opener, onOpenChange)
  await act(async () => {
    await view.result.current.delivery.close()
  })
  const blocked = view.result.current.editor.status
  // A changed note, then Open in editor: the viewer asks about the change first.
  act(() => {
    view.result.current.editor.open('n1')
  })
  act(() => view.result.current.editor.setDraftText('look over there'))
  const openInEditor = vi.fn()
  await act(async () => {
    await view.result.current.delivery.close(openInEditor)
  })
  expect(view.result.current.editor.confirm?.reason).toBe('close')
  act(() => view.result.current.editor.setConfirm(null))
  // The error line from the first Close is still there; its Discard closes, and goes nowhere after.
  act(() => {
    if (blocked?.kind === 'error') {
      blocked.discard?.()
    }
  })
  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(openInEditor).not.toHaveBeenCalled()
})

it('a question Open in editor raised, once answered, still goes to the editor', async () => {
  const { opener } = chat()
  const onOpenChange = vi.fn()
  const view = viewer(opener, onOpenChange)
  act(() => {
    view.result.current.editor.open('n1')
  })
  act(() => view.result.current.editor.setDraftText('look over there'))
  const openInEditor = vi.fn()
  await act(async () => {
    await view.result.current.delivery.close(openInEditor)
  })
  expect(view.result.current.editor.confirm?.reason).toBe('close')
  // Save: the viewer goes on with the Close (as its prompt effect does).
  act(() => {
    view.result.current.editor.commit()
  })
  await act(async () => {
    await view.result.current.delivery.resumeClose()
  })
  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(openInEditor).toHaveBeenCalledTimes(1)
})
