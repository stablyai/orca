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
  expect(set.place(second)).toBeNull()
  const removeSecond = set.add(second, nodeAt(2))
  expect(set.place(second)).toEqual({ current: second, previous: null, next: null })
  set.add(third, nodeAt(3))
  set.add(first, nodeAt(1))

  expect(set.place(first)).toEqual({ current: first, previous: null, next: second })
  expect(set.place(second)).toEqual({ current: second, previous: first, next: third })
  expect(set.place(third)).toEqual({ current: third, previous: second, next: null })
  removeSecond()
  expect(set.place(first)).toEqual({ current: first, previous: null, next: third })
  expect(set.place(second)).toBeNull()
})

it('does not step to an image whose read failed, but lets one that failed while open be left', () => {
  const set = createMobileNativeChatImageSet()
  const first = { uri: 'data:image/png;base64,AA', label: 'first' }
  const slot = { row: 'row-2', source: '/host/gone.png' }
  const reading = { uri: null, label: 'gone', slot }
  const failed = { uri: null, label: 'gone', failed: true as const, slot }
  const third = { uri: 'data:image/png;base64,CC', label: 'third' }
  set.add(first, nodeAt(1))
  set.add(failed, nodeAt(2))
  set.add(third, nodeAt(3))

  expect(set.place(first)).toEqual({ current: first, previous: null, next: third })
  expect(set.place(reading)).toEqual({ current: failed, previous: first, next: third })
})

it('skips an image the viewer could not decode once the reader has left it', () => {
  const set = createMobileNativeChatImageSet()
  const first = { uri: 'data:image/png;base64,AA', label: 'first' }
  const uri = 'https://example.com/broken.png'
  const broken = { uri, label: 'broken', slot: { row: 'row-2', source: uri } }
  const third = { uri: 'data:image/png;base64,CC', label: 'third' }
  set.add(first, nodeAt(1))
  set.add(broken, nodeAt(2))
  set.add(third, nodeAt(3))

  set.fail(broken)
  expect(set.place(broken)).toEqual({ current: broken, previous: first, next: third })
  expect(set.place(first)).toEqual({ current: first, previous: null, next: third })
  expect(set.place(third)).toEqual({ current: third, previous: first, next: null })

  // A later load in the viewer succeeded.
  set.recover(broken)
  expect(set.place(first)).toEqual({ current: first, previous: null, next: broken })
  expect(set.place(third)).toEqual({ current: third, previous: broken, next: null })
})

it('retains the bytes delivered after a redraw and trim without switching to the same file elsewhere', () => {
  const set = createMobileNativeChatImageSet()
  const uri = 'data:image/png;base64,AA'
  const source = '/host/shot.png'
  const open = { uri: null, label: 'shot', slot: { row: 'row-1', source } }
  // The same file again in the same row, and still being read in a later row.
  const beside = { uri, label: 'shot', slot: { row: 'row-1', source } }
  const elsewhere = { uri: null, label: 'shot', slot: { row: 'row-2', source } }
  const removeBeside = set.add(beside, nodeAt(1))
  const removeOpen = set.add(open, nodeAt(2))
  set.add(elsewhere, nodeAt(3))
  expect(set.place(open)).toEqual({ current: open, previous: beside, next: elsewhere })

  removeBeside()
  removeOpen()
  const besideAgain = { ...beside, slot: { row: 'row-1', source } }
  const openAgain = { ...open, uri, slot: { row: 'row-1', source } }
  const removeBesideAgain = set.add(besideAgain, nodeAt(1))
  const removeOpenAgain = set.add(openAgain, nodeAt(2))
  const place = set.place(open)
  expect(place?.current).toBe(openAgain)
  expect(place?.previous).toBe(besideAgain)
  expect(place?.next).toBe(elsewhere)

  // The row is trimmed: the twin in row 2 is not the open image.
  removeBesideAgain()
  removeOpenAgain()
  expect(set.place(open)).toBeNull()
  expect(set.latest(open)).toBe(openAgain)
})
