import { describe, expect, it } from 'vitest'
import { getFileDeleteErrorMessage } from './file-explorer-delete-classification'

describe('getFileDeleteErrorMessage', () => {
  it("drops Electron's invoke wrapper from a failed local delete", () => {
    const error = new Error(
      "Error invoking remote method 'fs:deletePath': Error: Failed to move item to the Trash: EACCES"
    )
    expect(getFileDeleteErrorMessage(error)).toBe('Failed to move item to the Trash: EACCES')
  })

  it('leaves an empty wrapped failure to the caller fallback copy', () => {
    const error = new Error("Error invoking remote method 'fs:deletePath': Error: ")
    expect(getFileDeleteErrorMessage(error)).toBeUndefined()
  })
})
