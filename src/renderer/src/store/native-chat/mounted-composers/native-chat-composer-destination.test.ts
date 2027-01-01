// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import {
  hasChatSurfaceInFront,
  nativeChatComposerInFront,
  registerNativeChatComposerDestination
} from './native-chat-composer-destination'
import type { NativeChatComposerHandle } from './native-chat-composer-handle'

const releases: (() => void)[] = []
afterEach(() => {
  releases.splice(0).forEach((release) => release())
  document.body.replaceChildren()
})

function readyHandle(): NativeChatComposerHandle {
  return {
    acceptsText: () => true,
    insertAgentReferences: () => false,
    focus: () => false,
    insertTypedText: () => false,
    appendText: () => {},
    handlePasteEvent: () => {},
    pasteFromClipboard: () => {},
    contains: () => false
  }
}

function mountBox(surface: string, { primary = true, used = false } = {}): HTMLElement {
  const root = document.createElement('div')
  root.setAttribute(surface, 'true')
  const box = root.appendChild(document.createElement('div'))
  document.body.append(root)
  releases.push(registerNativeChatComposerDestination(box, { current: readyHandle() }, primary))
  if (used) {
    box.dispatchEvent(new Event('focusin', { bubbles: true }))
  }
  return box
}

it('writes a plugin’s text into the launch box shown, never into one hidden or beside it', () => {
  mountBox('data-native-chat-notes-root', { used: true })
  expect(nativeChatComposerInFront()).toBeNull()

  const page = mountBox('data-start-page')
  mountBox('data-start-page', { primary: false, used: true })
  expect(nativeChatComposerInFront()?.element).toBe(page)
  page.parentElement!.style.display = 'none'
  expect(nativeChatComposerInFront()).toBeNull()

  // The card floats over the chat used last, before its own box is ever focused.
  mountBox('data-native-chat-root', { used: true })
  const card = mountBox('data-agent-launch-card')
  expect(nativeChatComposerInFront()?.element).toBe(card)
})

it.each(['data-agent-launch-card', 'data-start-page'])(
  'writes nothing into the chat behind %s while its own box loads',
  (surface) => {
    const chat = mountBox('data-native-chat-root', { used: true })
    const loading = document.createElement('div')
    loading.setAttribute(surface, '')
    document.body.append(loading)
    expect(nativeChatComposerInFront()).toBeNull()

    const box = loading.appendChild(document.createElement('div'))
    const handle: { current: NativeChatComposerHandle | null } = { current: null }
    releases.push(registerNativeChatComposerDestination(box, handle, true))
    expect(nativeChatComposerInFront()).toBeNull()
    handle.current = readyHandle()
    box.dispatchEvent(new Event('focusin', { bubbles: true }))
    expect(nativeChatComposerInFront()?.element).toBe(box)

    loading.style.display = 'none'
    expect(nativeChatComposerInFront()?.element).toBe(chat)
  }
)

it('prefers an unfocused StartPage over a used chat behind it and ignores unfocused split groups', () => {
  const chat = mountBox('data-native-chat-root', { used: true })
  const page = mountBox('data-start-page')
  expect(nativeChatComposerInFront()?.element).toBe(page)

  page.parentElement!.style.display = 'none'
  expect(nativeChatComposerInFront()?.element).toBe(chat)
  expect(hasChatSurfaceInFront()).toBe(true)

  // Split view with a terminal focused beside an unfocused chat pane: no chat owns the front.
  const splitWrapper = document.createElement('div')
  splitWrapper.setAttribute('data-unfocused-split-group', '')
  document.body.append(splitWrapper)
  splitWrapper.append(chat.parentElement!)
  expect(nativeChatComposerInFront()).toBeNull()
  expect(hasChatSurfaceInFront()).toBe(false)

  // A loading launch surface over that terminal still claims the front so plugins do not type behind it.
  const loadingCard = document.createElement('div')
  loadingCard.setAttribute('data-agent-launch-card', '')
  document.body.append(loadingCard)
  expect(nativeChatComposerInFront()).toBeNull()
  expect(hasChatSurfaceInFront()).toBe(true)
})
