import { expect, it } from 'vitest'
import { addRepoDialogPreferredHostId } from './add-repo-dialog-preferred-host'

it('pins a dropped Windows folder to this computer so no WSL default can claim it', () => {
  expect(
    addRepoDialogPreferredHostId({
      entryRequest: null,
      droppedHostPath: null,
      droppedLocalPath: 'C:\\src\\app'
    })
  ).toBe('local')
})

it('leaves the host open when nothing was dropped', () => {
  expect(
    addRepoDialogPreferredHostId({
      entryRequest: null,
      droppedHostPath: null,
      droppedLocalPath: ''
    })
  ).toBeNull()
})
