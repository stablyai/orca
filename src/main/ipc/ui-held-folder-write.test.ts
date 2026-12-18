import { expect, it } from 'vitest'
import { heldUiWriteRefusal } from './ui-held-folder-write'

it('refuses a folder write while a workspace move is holding UI saves', () => {
  expect(heldUiWriteRefusal({ held: true, appRailIntroSeen: false, hasFolderLayout: true })).toBe(
    'folders'
  )
  expect(heldUiWriteRefusal({ held: true, appRailIntroSeen: true, hasFolderLayout: true })).toBe(
    'intro'
  )
  expect(
    heldUiWriteRefusal({ held: false, appRailIntroSeen: false, hasFolderLayout: true })
  ).toBeNull()
  expect(
    heldUiWriteRefusal({ held: true, appRailIntroSeen: false, hasFolderLayout: false })
  ).toBeNull()
})
