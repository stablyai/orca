// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatComposerHandle } from '../native-chat-composer-types'

async function setup() {
  vi.resetModules()
  const module = await import('./native-chat-composer-destination')
  const box = (scopeKey: string) => {
    const element = document.body.appendChild(document.createElement('div'))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the handle's identity is compared.
    const handle = {} as NativeChatComposerHandle
    const unmount = module.registerNativeChatComposerDestination(
      element,
      { current: handle },
      true,
      scopeKey
    )
    return { element, handle, unmount, use: () => element.dispatchEvent(new Event('focusin')) }
  }
  return {
    box,
    observe: module.observeNativeChatComposerUse,
    find: () => module.lastUsedNativeChatComposer(document.body)
  }
}

describe('lastUsedNativeChatComposer', () => {
  beforeEach(() => document.body.replaceChildren())

  it('never falls back to another chat when the last used one is hidden or closed', async () => {
    const { box, find } = await setup()
    const used = box('chat-a')
    box('chat-b')
    used.use()
    expect(find()).toBe(used.handle)
    used.element.hidden = true
    expect(find()).toBeNull()
    used.unmount()
    expect(find()).toBeNull()
  })

  it('follows the last used chat when its message box remounts', async () => {
    const { box, find } = await setup()
    const first = box('chat-a')
    first.use()
    first.unmount()
    first.element.remove()
    expect(find()).toBeNull()
    expect(box('chat-a').handle).toBe(find())
  })

  it('takes the only chat shown before any was used, but does not guess between two', async () => {
    const { box, find } = await setup()
    const only = box('chat-a')
    expect(find()).toBe(only.handle)
    box('chat-b')
    expect(find()).toBeNull()
  })

  it('reports use, so main can remember the window', async () => {
    const { box, observe } = await setup()
    const used = vi.fn()
    const stop = observe(used)
    const chat = box('chat-a')
    chat.use()
    stop()
    chat.use()
    expect(used).toHaveBeenCalledTimes(1)
  })
})
