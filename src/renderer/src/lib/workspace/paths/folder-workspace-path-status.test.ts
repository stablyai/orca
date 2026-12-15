import { describe, expect, it } from 'vitest'
import { formatFolderWorkspaceCreateError } from './folder-workspace-path-status'

describe('formatFolderWorkspaceCreateError', () => {
  it('shows an uncoded refusal without the Electron IPC wrapper', () => {
    const refused = new Error(
      "Error invoking remote method 'folderWorkspaces:create': WslHostWindowsDriveRefusalError: This folder is on a Windows drive."
    )
    expect(formatFolderWorkspaceCreateError(refused).description).toBe(
      'This folder is on a Windows drive.'
    )
  })
})
