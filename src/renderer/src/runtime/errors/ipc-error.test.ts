import { describe, expect, it } from 'vitest'
import { readIpcErrorMessage, unwrapIpcErrorMessage } from './ipc-error'

describe('ipc error envelope unwrapping', () => {
  it('returns undefined when an Electron IPC wrapper carries only a bare error class name', () => {
    expect(
      readIpcErrorMessage(
        new Error("Error invoking remote method 'speech:clearOpenAiApiKey': Error")
      )
    ).toBeUndefined()
    expect(
      readIpcErrorMessage(
        new Error("Error invoking remote method 'speech:clearOpenAiApiKey': TypeError")
      )
    ).toBeUndefined()
    expect(
      readIpcErrorMessage(
        new Error("Error occurred in handler for 'speech:clearOpenAiApiKey': Error")
      )
    ).toBeUndefined()
    expect(
      readIpcErrorMessage(
        new Error(
          "Error invoking remote method 'speech:clearOpenAiApiKey': Error occurred in handler for 'speech:clearOpenAiApiKey': Error"
        )
      )
    ).toBeUndefined()
  })

  it('preserves unwrapped messages and local errors while stripping Electron wrappers', () => {
    expect(
      readIpcErrorMessage(
        new Error(
          "Error invoking remote method 'speech:clearOpenAiApiKey': Error: EACCES: permission denied"
        )
      )
    ).toBe('EACCES: permission denied')
    expect(
      readIpcErrorMessage(
        new Error("Error invoking remote method 'speech:clearOpenAiApiKey': TypeError: bad handle")
      )
    ).toBe('bad handle')
    expect(
      readIpcErrorMessage(
        new Error(
          "Error invoking remote method 'speech:clearOpenAiApiKey': Error occurred while clearing"
        )
      )
    ).toBe('Error occurred while clearing')
    expect(
      readIpcErrorMessage(
        new Error("Error invoking remote method 'speech:clearOpenAiApiKey': Error: MyCustomError")
      )
    ).toBe('MyCustomError')
    expect(unwrapIpcErrorMessage('TypeError: local renderer failure')).toBe(
      'TypeError: local renderer failure'
    )
    expect(unwrapIpcErrorMessage('Error')).toBe('Error')
  })
})
