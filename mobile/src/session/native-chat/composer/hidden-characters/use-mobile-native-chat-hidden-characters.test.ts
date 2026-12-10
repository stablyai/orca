import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import { useMobileNativeChatHiddenCharacters } from './use-mobile-native-chat-hidden-characters'

type Hidden = ReturnType<typeof useMobileNativeChatHiddenCharacters>

let tree: ReactTestRenderer | null = null
afterEach(() => {
  const shown = tree
  tree = null
  if (shown) {
    act(() => shown.unmount())
  }
})

/** The hook as its latest render sees it, since reporting a removal re-renders. */
function hiddenFor(draft: string): () => Hidden {
  let hidden: Hidden | null = null
  function Probe() {
    hidden = useMobileNativeChatHiddenCharacters('scope', draft)
    return null
  }
  act(() => {
    tree = create(createElement(Probe))
  })
  return () => hidden!
}

function attachedFrom(hidden: () => Hidden, pasted: string): string[] {
  const attached: string[] = []
  act(() => {
    hidden().stripping((text) => attached.push(text))!(pasted)
  })
  return attached
}

it('keeps a direction mark in a long paste when the draft is right-to-left', () => {
  const hidden = hiddenFor('مرحبا')
  expect(attachedFrom(hidden, '‏English')).toEqual(['‏English'])
  expect(hidden().removal).toBeNull()
})

it('removes a direction mark in a long paste when no draft is right-to-left', () => {
  const hidden = hiddenFor('Hello')
  expect(attachedFrom(hidden, '‏English')).toEqual(['English'])
  expect(hidden().removal).toEqual({ count: 1, kinds: ['direction'] })
})
