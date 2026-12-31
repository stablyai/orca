// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import {
  nativeChatComposerInFront,
  registerNativeChatComposerDestination
} from './native-chat-composer-destination'
import type { NativeChatComposerHandle } from './native-chat-composer-handle'

const releases: (() => void)[] = []
afterEach(() => {
  releases.splice(0).forEach((release) => release())
  document.body.replaceChildren()
})

function mountBox(surface: string, { primary = true, used = false } = {}): HTMLElement {
  const root = document.createElement('div')
  root.setAttribute(surface, 'true')
  const box = root.appendChild(document.createElement('div'))
  document.body.append(root)
  const handle: Partial<NativeChatComposerHandle> = { acceptsText: () => true }
  releases.push(
    registerNativeChatComposerDestination(
      box,
      { current: handle as NativeChatComposerHandle },
      primary
    )
  )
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
    handle.current = { acceptsText: () => true } as NativeChatComposerHandle
    box.dispatchEvent(new Event('focusin', { bubbles: true }))
    expect(nativeChatComposerInFront()?.element).toBe(box)

    loading.style.display = 'none'
    expect(nativeChatComposerInFront()?.element).toBe(chat)
  }
)
