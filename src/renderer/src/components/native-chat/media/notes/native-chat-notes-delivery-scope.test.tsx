// @vitest-environment happy-dom
// The viewer's hand-off through its real delivery hook when the chat changes under it: the message
// box shows another draft, a queued message is being edited, Discard is pressed while Close tries
// again, several hand-offs fail, the box only appears after the viewer opened, and someone else
// writes while the marked copy is saved.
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
import {
  resetNativeChatNotesNoticesForTests,
  useNativeChatNotesNotice
} from './native-chat-notes-notice'
import type { NativeChatMediaNote } from './native-chat-media-notes'
import type * as DraftJournal from '../../drafts/native-chat-composer-draft-journal'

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

const A = 'agent-session:a'
const B = 'agent-session:b'
const NOTES: NativeChatMediaNote[] = [
  { id: 'n1', number: 1, text: 'look here', mark: { kind: 'pin', x: 0.5, y: 0.5 } }
]
const LOADED = { size: { width: 10, height: 10 }, image: new Image() }
const noop = (): void => {}
const draft = (scope: string) => {
  const { text, images } = readNativeChatComposerDraft(scope)
  return { text, ids: images.map(({ id }) => id) }
}
const lineIn = (scope: string) => renderHook(() => useNativeChatNotesNotice(scope))

type Handle = NativeChatComposerHandle & {
  attachGeneratedImage: Mock<(image: Blob) => Promise<string | null>>
}

/** The marked copy lands in the draft the box shows when it lands, as the box's own paste does. */
function land(box: HTMLElement, id = 'marked'): string {
  const scope = box.dataset.nativeChatComposerScope!
  appendToNativeChatComposerDraft(scope, { images: [{ id, path: `/${id}.png` }] })
  insertImageReferences(scope, null, [id])
  return id
}

function handleFor(
  attach: () => Promise<string | null>,
  blocked: () => ReturnType<NonNullable<NativeChatComposerHandle['notesBlocked']>> = () => null
): Handle {
  return {
    insertAgentReferences: () => false,
    focus: () => true,
    insertTypedText: () => false,
    acceptsText: () => true,
    appendText: noop,
    handlePasteEvent: noop,
    pasteFromClipboard: noop,
    contains: () => false,
    notesBlocked: blocked,
    attachGeneratedImage: vi.fn(attach)
  }
}

/** A chat root with its row's tile; `box` mounts its message box (now or later). */
function chatRoot(): {
  root: HTMLElement
  opener: { current: Element | null }
  box: (scope: string, handle: Handle) => { element: HTMLElement; unregister: () => void }
} {
  const root = document.createElement('div')
  root.dataset.nativeChatRoot = 'true'
  const tile = document.createElement('button')
  root.append(tile)
  document.body.append(root)
  return {
    root,
    opener: { current: tile },
    box: (scope, handle) => {
      const element = document.createElement('div')
      element.dataset.nativeChatComposerScope = scope
      root.prepend(element)
      const unregister = registerNativeChatComposerDestination(
        element,
        { current: handle },
        true,
        scope
      )
      return { element, unregister }
    }
  }
}

/** The new-chat box reused for another chat: same element, now registered for `to`. */
function reuse(
  box: { element: HTMLElement; unregister: () => void },
  to: string,
  handle: Handle
): void {
  box.unregister()
  box.element.dataset.nativeChatComposerScope = to
  box.unregister = registerNativeChatComposerDestination(box.element, { current: handle }, true, to)
}

function viewer(
  opener: { current: Element | null },
  onOpenChange: (open: boolean) => void,
  title = 'a.png',
  notes: readonly NativeChatMediaNote[] = NOTES
) {
  return renderHook(() => {
    const editor = useNativeChatNotesEditor({ notes })
    const delivery = useNativeChatNotesDelivery({
      opener,
      loaded: LOADED,
      editor,
      title,
      onOpenChange,
      showPanel: noop,
      onRestored: noop
    })
    return { editor, delivery }
  })
}

const errorOf = (view: ReturnType<typeof viewer>) => {
  const { status } = view.result.current.editor
  return status?.kind === 'error' ? status : null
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

/** Close on chat A with the marked copy's save held; `meanwhile` runs before it lands. */
async function closeWhileSaving(meanwhile: (chat: ReturnType<typeof setUp>) => void) {
  const chat = setUp()
  const onOpenChange = vi.fn()
  const view = viewer(chat.opener, onOpenChange)
  let closing!: Promise<void>
  act(() => {
    closing = view.result.current.delivery.close()
  })
  await vi.waitFor(() => expect(chat.handle.attachGeneratedImage).toHaveBeenCalledTimes(1))
  meanwhile(chat)
  await act(async () => {
    chat.saved.resolve()
    await closing
  })
  return { view, onOpenChange }
}

function setUp() {
  updateNativeChatComposerDraft(A, { text: 'please check' }, 'immediate')
  const saved = Promise.withResolvers<void>()
  const root = chatRoot()
  const handle = handleFor(async () => {
    await saved.promise
    return land(box.element)
  })
  const box = root.box(A, handle)
  return { ...root, handle, saved, element: box }
}

it('a new-chat box reused for another chat while the copy is saved keeps nothing in either draft', async () => {
  const { view, onOpenChange } = await closeWhileSaving(({ element, handle }) =>
    reuse(element, B, handle)
  )
  expect(draft(B)).toEqual({ text: '', ids: [] })
  expect(draft(A)).toEqual({ text: 'please check', ids: [] })
  expect(onOpenChange).not.toHaveBeenCalled()
  expect(errorOf(view)?.message).toBe('No message box to add notes to.')
  expect(view.result.current.editor.notes).toHaveLength(1)
})

it('a copy saved into its draft before the box is reused for another chat is taken back', async () => {
  const chat = setUp()
  const onOpenChange = vi.fn()
  const view = viewer(chat.opener, onOpenChange)
  // The copy lands in A; the box shows B before the notes text goes in.
  chat.handle.attachGeneratedImage.mockImplementation(async () => {
    const id = land(chat.element.element)
    reuse(chat.element, B, chat.handle)
    return id
  })
  await act(async () => {
    await view.result.current.delivery.close()
  })
  expect(onOpenChange).not.toHaveBeenCalled()
  expect(errorOf(view)?.message).toBe('No message box to add notes to.')
  expect(draft(A)).toEqual({ text: 'please check', ids: [] })
  expect(draft(B)).toEqual({ text: '', ids: [] })
})

it('a viewer that goes while the copy is saved and the box is reused reports in its own draft only', async () => {
  const chat = setUp()
  const view = viewer(chat.opener, vi.fn())
  const lineA = lineIn(A)
  const lineB = lineIn(B)
  let closing!: Promise<void>
  act(() => {
    closing = view.result.current.delivery.close()
  })
  await vi.waitFor(() => expect(chat.handle.attachGeneratedImage).toHaveBeenCalledTimes(1))
  view.unmount()
  reuse(chat.element, B, chat.handle)
  await act(async () => {
    chat.saved.resolve()
    await closing
  })
  expect(draft(B)).toEqual({ text: '', ids: [] })
  expect(draft(A)).toEqual({ text: 'please check', ids: [] })
  await vi.waitFor(() => expect(lineA.result.current?.text).toBe('Notes on a.png weren’t added.'))
  expect(lineB.result.current).toBeNull()
})

it('a viewer that goes after its box was reused for another chat adds nothing there and says so in its own', async () => {
  const chat = setUp()
  chat.saved.resolve()
  const view = viewer(chat.opener, vi.fn())
  const lineA = lineIn(A)
  const lineB = lineIn(B)
  reuse(chat.element, B, chat.handle)
  view.unmount()
  await vi.waitFor(() => expect(lineA.result.current?.text).toBe('Notes on a.png weren’t added.'))
  expect(chat.handle.attachGeneratedImage).not.toHaveBeenCalled()
  expect(draft(B)).toEqual({ text: '', ids: [] })
  expect(lineB.result.current).toBeNull()
})

it('a viewer that goes while a queued message is edited in the same chat says so in its own draft', async () => {
  const chat = setUp()
  const view = viewer(chat.opener, vi.fn())
  // The user edits a queued message: its own box, in the same chat, is now the one in use.
  const editing = chat.box(
    'agent-session:a:queued-edit',
    handleFor(
      async () => null,
      () => 'editing'
    )
  )
  editing.element.dispatchEvent(new Event('focusin'))
  const lineA = lineIn(A)
  const lineEdit = lineIn('agent-session:a:queued-edit')
  view.unmount()
  await vi.waitFor(() => expect(lineA.result.current?.text).toBe('Notes on a.png weren’t added.'))
  expect(lineEdit.result.current).toBeNull()
})

it('Discard while Close tries again waits, so the notes have one outcome: added', async () => {
  const root = chatRoot()
  let attempt = 0
  const retry = Promise.withResolvers<void>()
  const { element } = root.box(
    A,
    handleFor(async () => {
      if (++attempt === 1) {
        return null
      }
      await retry.promise
      return land(element)
    })
  )
  const onOpenChange = vi.fn()
  const view = viewer(root.opener, onOpenChange)
  const line = lineIn(A)
  await act(async () => {
    await view.result.current.delivery.close()
  })
  expect(errorOf(view)?.message).toBe('Couldn’t add the marked image.')
  let closing!: Promise<void>
  act(() => {
    closing = view.result.current.delivery.close()
  })
  await vi.waitFor(() => expect(attempt).toBe(2))
  act(() => errorOf(view)?.discard?.())
  expect(onOpenChange).not.toHaveBeenCalled()
  await act(async () => {
    retry.resolve()
    await closing
  })
  expect(onOpenChange).toHaveBeenCalledTimes(1)
  expect(draft(A).ids).toEqual(['marked'])
  expect(draft(A).text).toContain('1. look here')
  expect(line.result.current).toBeNull()
})

it('Discard while Close tries again waits, so the notes have one outcome: kept here with the failure', async () => {
  const root = chatRoot()
  let attempt = 0
  const retry = Promise.withResolvers<void>()
  root.box(
    A,
    handleFor(async () => {
      if (++attempt === 2) {
        await retry.promise
        throw new Error('save failed')
      }
      return null
    })
  )
  const onOpenChange = vi.fn()
  const view = viewer(root.opener, onOpenChange)
  const line = lineIn(A)
  await act(async () => {
    await view.result.current.delivery.close()
  })
  let closing!: Promise<void>
  act(() => {
    closing = view.result.current.delivery.close()
  })
  await vi.waitFor(() => expect(attempt).toBe(2))
  act(() => errorOf(view)?.discard?.())
  await act(async () => {
    retry.resolve()
    await closing
  })
  expect(onOpenChange).not.toHaveBeenCalled()
  expect(errorOf(view)?.message).toBe('Couldn’t add the marked image.')
  expect(view.result.current.editor.notes).toHaveLength(1)
  expect(line.result.current).toBeNull()
  // Now nothing is in flight: Discard closes.
  act(() => errorOf(view)?.discard?.())
  expect(onOpenChange).toHaveBeenCalledTimes(1)
})

it('two viewers’ notes lost in the same draft are both named until dismissed', async () => {
  const root = chatRoot()
  root.box(
    A,
    handleFor(
      async () => null,
      () => 'command'
    )
  )
  const line = lineIn(A)
  viewer(root.opener, vi.fn(), 'a.png').unmount()
  viewer(root.opener, vi.fn(), 'b.png').unmount()
  await vi.waitFor(() =>
    expect(line.result.current?.text).toBe(
      'Notes on a.png weren’t added. Notes on b.png weren’t added.'
    )
  )
  act(() => line.result.current?.onDismiss?.())
  expect(line.result.current).toBeNull()
})

it('a viewer opened before its message box was there reports its lost notes once the box is back', async () => {
  const root = chatRoot()
  const view = viewer(root.opener, vi.fn(), 'a.png', [])
  // The box comes back (it was remounting when the viewer opened), holding a command.
  root.box(
    A,
    handleFor(
      async () => null,
      () => 'command'
    )
  )
  act(() => {
    view.result.current.editor.place({ kind: 'pin', x: 0.5, y: 0.5 })
  })
  act(() => view.result.current.editor.setDraftText('look here'))
  act(() => {
    view.result.current.editor.commit()
  })
  expect(view.result.current.editor.notes).toHaveLength(1)
  const line = lineIn(A)
  view.unmount()
  await vi.waitFor(() => expect(line.result.current?.text).toBe('Notes on a.png weren’t added.'))
})

it('notes taken back keep a line break typed after the copy while it was saved', async () => {
  updateNativeChatComposerDraft(A, { text: 'please check' }, 'immediate')
  const root = chatRoot()
  const saved = Promise.withResolvers<void>()
  const { element } = root.box(
    A,
    handleFor(async () => {
      // The chip goes in at once; its copy is saved after.
      const id = land(element)
      await saved.promise
      return id
    })
  )
  const view = viewer(root.opener, vi.fn())
  let closing!: Promise<void>
  act(() => {
    closing = view.result.current.delivery.close()
  })
  await vi.waitFor(() => expect(draft(A).ids).toEqual(['marked']))
  // The user ends the message with a line break while the copy is saved.
  const typed = `${readNativeChatComposerDraft(A).text}\n`
  updateNativeChatComposerDraft(A, { text: typed }, 'immediate')
  // The notes text can't be saved with the message, so the hand-off takes back what it added.
  journal.refuse = true
  await act(async () => {
    saved.resolve()
    await closing
  })
  expect(errorOf(view)?.message).toBe('Couldn’t add the marked image.')
  expect(draft(A).ids).toEqual([])
  expect(draft(A).text).toMatch(/^please check\n+$/)
  expect(draft(A).text).not.toBe('please check')
})
