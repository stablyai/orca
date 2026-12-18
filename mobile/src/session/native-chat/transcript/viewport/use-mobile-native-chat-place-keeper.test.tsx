import { createElement, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import {
  mobileNativeChatRowId,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import {
  forgetMobileNativeChatPlace,
  useMobileNativeChatPlaceKeeper,
  type MobileNativeChatDrawn
} from './use-mobile-native-chat-place-keeper'

function createScroller(drawnKeys: readonly string[]): MobileNativeChatScrollNode {
  const rowHeight = 200
  const children = drawnKeys.map((key, index) => {
    const top = index * rowHeight - 4000
    return {
      getBoundingClientRect: () => ({ top, bottom: top + rowHeight }),
      getAttribute: (name: string) => (name === 'data-testid' ? mobileNativeChatRowId(key) : null),
      querySelectorAll: () => [],
      nextElementSibling: null
    }
  })
  const rowBox = {
    getBoundingClientRect: () => ({ top: -4000, bottom: 800 }),
    getAttribute: () => null,
    querySelectorAll: () => [],
    nextElementSibling: null,
    children
  }
  return {
    scrollTop: -300,
    scrollHeight: drawnKeys.length * rowHeight,
    clientHeight: 780,
    getBoundingClientRect: () => ({ top: 0, bottom: 780 }),
    getAttribute: () => null,
    querySelectorAll: () => [],
    querySelector: (selector: string) => (selector === '[data-chat-rows]' ? rowBox : null)
  }
}

type HarnessState = {
  drawn: MobileNativeChatDrawn
  setDrawn: (next: MobileNativeChatDrawn) => void
  notePlace: (scroller: MobileNativeChatScrollNode) => void
  keepPlace: (scroller: MobileNativeChatScrollNode) => void
}

let renderer: ReactTestRenderer | null = null
let state: HarnessState | null = null
const scopes = new Set<string>()

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  state = null
  for (const scope of scopes) {
    forgetMobileNativeChatPlace(scope)
  }
  scopes.clear()
})

function mountKeeper(args: {
  scope: string
  keys: readonly string[]
  first: number
  following: () => boolean
  initialDrawn?: MobileNativeChatDrawn
}) {
  scopes.add(args.scope)
  const latest = {
    current: {
      first: args.first,
      n: args.keys.length,
      keys: args.keys,
      indexOf: new Map(args.keys.map((key, index) => [key, index])),
      layoutKey: 'default',
      rowKeys: {
        scope: args.scope,
        current: (key: string) => key,
        placement: (key: string) => key
      }
    }
  }
  function Harness() {
    const [drawn, setDrawn] = useState<MobileNativeChatDrawn>(
      args.initialDrawn ?? { scope: args.scope, firstKey: null, count: 0 }
    )
    const { notePlace, keepPlace } = useMobileNativeChatPlaceKeeper({
      latest,
      isFollowing: args.following,
      resting: () => true,
      write: () => {},
      setDrawn,
      onEndDistance: () => {},
      onPlaceRestored: () => {}
    })
    state = { drawn, setDrawn, notePlace, keepPlace }
    return null
  }
  act(() => {
    renderer = create(createElement(Harness))
  })
  return latest
}

it('anchors an unanchored opening window when a reader parks, and leaves following unanchored', () => {
  const keys = Array.from({ length: 100 }, (_, i) => `m${i}`)
  const scroller = createScroller(keys.slice(76))
  let following = true
  mountKeeper({ scope: 'park-opening', keys, first: 76, following: () => following })

  // Initial commit places the scope while following; drawn stays unanchored.
  act(() => {
    state!.keepPlace(scroller)
    state!.notePlace(scroller)
  })
  expect(state!.drawn).toEqual({ scope: 'park-opening', firstKey: null, count: 0 })

  // Parking anchors the opening window at its first drawn row.
  following = false
  act(() => {
    state!.notePlace(scroller)
  })
  expect(state!.drawn).toEqual({ scope: 'park-opening', firstKey: 'm76', count: 24 })

  // An already-anchored window keeps its existing head key.
  act(() => {
    state!.setDrawn({ scope: 'park-opening', firstKey: 'm64', count: 36 })
  })
  act(() => {
    state!.notePlace(scroller)
  })
  expect(state!.drawn).toEqual({ scope: 'park-opening', firstKey: 'm64', count: 36 })
})

it('re-anchors a stale drawn key that no longer exists in the transcript when parked', () => {
  const keys = Array.from({ length: 100 }, (_, i) => `r${i}`)
  const scroller = createScroller(keys.slice(76))
  mountKeeper({
    scope: 'park-stale',
    keys,
    first: 76,
    following: () => false,
    initialDrawn: { scope: 'park-stale', firstKey: 'deleted-head', count: 24 }
  })

  act(() => {
    state!.keepPlace(scroller)
    state!.notePlace(scroller)
  })
  expect(state!.drawn).toEqual({ scope: 'park-stale', firstKey: 'r76', count: 24 })
})
