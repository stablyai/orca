import { expect, it } from 'vitest'
import { createMobileNativeChatImageSet } from './mobile-native-chat-image-set'

function nodeAt(place: number): () => unknown {
  const node = {
    place,
    compareDocumentPosition: (other: { place: number }) => (other.place > place ? 4 : 2)
  }
  return () => node
}

it('steps through drawn images in reading order, without wrapping, whatever order they mounted in', () => {
  const set = createMobileNativeChatImageSet()
  const first = { uri: 'data:image/png;base64,AA', label: 'first' }
  const second = { uri: 'data:image/png;base64,BB', label: 'second' }
  const third = { uri: 'data:image/png;base64,CC', label: 'third' }
  expect(set.neighbors(second)).toBeNull()
  const removeSecond = set.add(second, nodeAt(2))
  expect(set.neighbors(second)).toBeNull()
  set.add(third, nodeAt(3))
  set.add(first, nodeAt(1))

  expect(set.neighbors(first)).toEqual({ previous: null, next: second })
  expect(set.neighbors(second)).toEqual({ previous: first, next: third })
  expect(set.neighbors(third)).toEqual({ previous: second, next: null })
  // A redrawn row registers an equal image under a new identity.
  expect(set.neighbors({ ...second })).toEqual({ previous: first, next: third })

  removeSecond()
  expect(set.neighbors(first)).toEqual({ previous: null, next: third })
  expect(set.neighbors(second)).toBeNull()
})
