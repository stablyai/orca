import { describe, expect, it } from 'vitest'
import { plainSshOpenFailureMessage } from './plain-ssh-open-error'

describe('plain SSH open IPC failure', () => {
  it('keeps the open reason without Electron’s invoke wrapper', () => {
    expect(
      plainSshOpenFailureMessage(
        new Error("Error invoking remote method 'plainSsh:open': Error: The host is offline")
      )
    ).toBe('The host is offline')
  })
})
