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

it('keeps an image that is still being read in the set, and hands its viewer the bytes once they arrive', () => {
  const set = createMobileNativeChatImageSet()
  const first = { uri: 'data:image/png;base64,AA', label: 'shot' }
  const slot = { occurrence: 'row-3:/host/shot.png' }
  const reading = { uri: null, label: 'shot', slot }
  // The same host file drawn in another row.
  const twin = { uri: null, label: 'shot', slot: { occurrence: 'row-2:/host/shot.png' } }
  set.add(first, nodeAt(1))
  const removeReading = set.add(reading, nodeAt(3))
  set.add(twin, nodeAt(2))

  expect(set.place(first)?.next).toBe(twin)
  expect(set.place(twin)?.next).toBe(reading)

  removeReading()
  const read = { uri: 'data:image/png;base64,BB', label: 'shot', slot }
  set.add(read, nodeAt(3))
  expect(set.place(reading)).toEqual({ current: read, previous: twin, next: null })
})

it('does not step to an image whose read failed, but lets one that failed while open be left', () => {
  const set = createMobileNativeChatImageSet()
  const first = { uri: 'data:image/png;base64,AA', label: 'first' }
  const slot = { occurrence: 'row-2:/host/gone.png' }
  const reading = { uri: null, label: 'gone', slot }
  const failed = { uri: null, label: 'gone', failed: true as const, slot }
  const third = { uri: 'data:image/png;base64,CC', label: 'third' }
  set.add(first, nodeAt(1))
  set.add(failed, nodeAt(2))
  set.add(third, nodeAt(3))

  expect(set.place(first)).toEqual({ current: first, previous: null, next: third })
  expect(set.place(reading)).toEqual({ current: failed, previous: first, next: third })
})

it('keeps the bytes of an image whose row is trimmed while it is open, and none for one trimmed mid-read', () => {
  const set = createMobileNativeChatImageSet()
  const slot = { occurrence: 'row-1:/host/shot.png' }
  const reading = { uri: null, label: 'shot', slot }
  const read = { uri: 'data:image/png;base64,BB', label: 'shot', slot }
  const gone = { uri: null, label: 'gone', slot: { occurrence: 'row-2:/host/gone.png' } }
  set.add(reading, nodeAt(1))()
  set.add(read, nodeAt(1))()
  set.add(gone, nodeAt(2))()

  expect(set.place(reading)).toBeNull()
  expect(set.latest(reading)).toBe(read)
  expect(set.latest(gone).uri).toBeNull()
})

it('skips an image the viewer could not decode once the reader has left it', () => {
  const set = createMobileNativeChatImageSet()
  const first = { uri: 'data:image/png;base64,AA', label: 'first' }
  const broken = { uri: 'https://example.com/broken.png', label: 'broken', slot: {} }
  const third = { uri: 'data:image/png;base64,CC', label: 'third' }
  set.add(first, nodeAt(1))
  set.add(broken, nodeAt(2))
  set.add(third, nodeAt(3))
  const before = set.version()

  set.fail(broken)
  expect(set.version()).not.toBe(before)
  expect(set.place(broken)).toEqual({ current: broken, previous: first, next: third })
  expect(set.place(first)).toEqual({ current: first, previous: null, next: third })
  expect(set.place(third)).toEqual({ current: third, previous: first, next: null })

  // A later load in the viewer succeeded.
  set.recover(broken)
  expect(set.place(first)).toEqual({ current: first, previous: null, next: broken })
  expect(set.place(third)).toEqual({ current: third, previous: broken, next: null })
})

it('follows an open image through a redraw of its row, but never swaps it for the same file drawn elsewhere', () => {
  const set = createMobileNativeChatImageSet()
  const uri = 'data:image/png;base64,AA'
  const open = { uri, label: 'shot', slot: { occurrence: 'row-1:/host/shot.png' } }
  // The same file again in the same row, and still being read in a later row.
  const beside = { uri, label: 'shot', slot: { occurrence: 'row-1:/host/shot.png' } }
  const elsewhere = { uri: null, label: 'shot', slot: { occurrence: 'row-2:/host/shot.png' } }
  const removeBeside = set.add(beside, nodeAt(1))
  const removeOpen = set.add(open, nodeAt(2))
  set.add(elsewhere, nodeAt(3))
  expect(set.place(open)).toEqual({ current: open, previous: beside, next: elsewhere })

  removeBeside()
  removeOpen()
  const besideAgain = { ...beside, slot: { occurrence: 'row-1:/host/shot.png' } }
  const openAgain = { ...open, slot: { occurrence: 'row-1:/host/shot.png' } }
  const removeBesideAgain = set.add(besideAgain, nodeAt(1))
  const removeOpenAgain = set.add(openAgain, nodeAt(2))
  expect(set.place(open)).toEqual({ current: openAgain, previous: besideAgain, next: elsewhere })

  // The row is trimmed: the twin in row 2 is not the open image.
  removeBesideAgain()
  removeOpenAgain()
  expect(set.place(open)).toBeNull()
  expect(set.latest(open)).toBe(openAgain)
})

it('keeps bytes that arrived after a redraw when the row is then trimmed', () => {
  const set = createMobileNativeChatImageSet()
  const reading = { uri: null, label: 'shot', slot: { occurrence: 'row-1:/host/shot.png' } }
  set.add(reading, nodeAt(1))()
  const read = {
    uri: 'data:image/png;base64,BB',
    label: 'shot',
    slot: { occurrence: 'row-1:/host/shot.png' }
  }
  const removeRead = set.add(read, nodeAt(1))
  expect(set.place(reading)?.current).toBe(read)

  removeRead()
  expect(set.place(reading)).toBeNull()
  expect(set.latest(reading)).toBe(read)
})
