import { describe, expect, it } from 'vitest'
import { toBrowserClientHostPrepareIpcError } from '../../../../../shared/browser/client-hosting/browser-client-host-prepare-error-code'
import {
  browserCreateErrorForLog,
  browserCreateFailureCode
} from './web-runtime-browser-create-failure-code'

it("a user link's failed navigation logs its code, never the URL in the host's message", () => {
  const hostError = Object.assign(
    new Error('ERR_NAME_NOT_RESOLVED loading https://example.com/?token=fixture-secret'),
    { code: 'browser_error' }
  )
  expect(browserCreateErrorForLog('operation-only', hostError)).toBe('browser_error')
  expect(browserCreateErrorForLog('operation-only', new Error('https://example.com/'))).toBe(
    'no code'
  )
})

/** Simulates Electron ipcMain.handle -> ipcRenderer.invoke stripping .code and prefixing the message. */
function throughElectronIpcAndRendererWrap(mainError: unknown): Error {
  const ipcError = toBrowserClientHostPrepareIpcError(mainError)
  const rendererIpcError = new Error(
    `Error invoking remote method 'runtimeEnvironments:prepareBrowserClientHostPlacement': Error: ${ipcError.message}`
  )
  return new Error(
    "Couldn't start the remote browser on this desktop. Check the paired connection and try again.",
    { cause: rendererIpcError }
  )
}

describe('browser client host prepare error code propagation', () => {
  it('strips arbitrary error text, URLs, and unknown host codes before crossing IPC', () => {
    const withUrl = new Error('Failed preparing https://private.example/reset?token=secret123')
    const ipcForUrl = toBrowserClientHostPrepareIpcError(withUrl)
    expect(ipcForUrl.message).not.toContain('private.example')
    expect(ipcForUrl.message).not.toContain('secret123')
    expect(browserCreateFailureCode(throughElectronIpcAndRendererWrap(withUrl))).toBeNull()

    const withUnknownCode = Object.assign(new Error('secret prose'), {
      code: 'custom_unlisted_token_999'
    })
    const ipcForUnknown = toBrowserClientHostPrepareIpcError(withUnknownCode)
    expect(ipcForUnknown.message).not.toContain('custom_unlisted_token_999')
    expect(ipcForUnknown.message).not.toContain('secret prose')
    expect(browserCreateFailureCode(throughElectronIpcAndRendererWrap(withUnknownCode))).toBeNull()
  })
})
