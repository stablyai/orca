import { expect, it } from 'vitest'
import { getDefaultUIState } from '../../../../../shared/orca-profiles/constants'
import { omitPairingLocalUiFields } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import { mergeWebUIState } from './web-ui-state'

const open = {
  folders: [{ id: 'work', name: 'Work', collapsed: false }],
  membership: {}
}

it('keeps both tabs’ folder edits and does not send the base layout to the host', () => {
  const stored = mergeWebUIState(getDefaultUIState(), {
    botSidebarFolders: { folders: open.folders, membership: { 'local/review': 'work' } },
    botSidebarFoldersBase: { folders: [], membership: {} }
  })
  const next = mergeWebUIState(stored, {
    botSidebarFolders: {
      folders: [{ id: 'work', name: 'Work', collapsed: true }],
      membership: {}
    },
    botSidebarFoldersBase: open
  })
  expect(next.botSidebarFolders).toEqual({
    folders: [{ id: 'work', name: 'Work', collapsed: true }],
    membership: { 'local/review': 'work' }
  })
  expect(
    omitPairingLocalUiFields({ botSidebarFoldersBase: open, rightSidebarOpen: false })
  ).toEqual({ rightSidebarOpen: false })
})
