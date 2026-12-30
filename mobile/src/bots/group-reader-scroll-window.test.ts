import { expect, it } from 'vitest'
import { groupScrollIsByReader, retainGroupReaderWindow } from './group-reader-scroll-window'

// The group transcript has no drag events on web, so a touch opens a short window. A jump or a
// pin inside that window was kept as the reader's and following stopped short of the end.
it('drops the reader window when the group transcript scrolls itself', () => {
  const touchedAt = 10_000
  const during = 10_050
  expect(groupScrollIsByReader(retainGroupReaderWindow(touchedAt, false), during)).toBe(true)
  expect(groupScrollIsByReader(retainGroupReaderWindow(touchedAt, true), during)).toBe(false)
})
