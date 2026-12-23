import { describe, expect, it } from 'vitest'
import { HostCopyError } from '../../../../shared/host-copy/host-copy-error'
import { AntigravityKeychainAccessError } from '../../../antigravity/native-macos-credentials'
import { mapRuntimeError } from './rpc-response'

const meta = { runtimeId: 'runtime-1' }

describe('mapRuntimeError with host copy', () => {
  it('keeps runtime_error and the English message and sends the code in data.hostCopy', () => {
    expect(
      mapRuntimeError('1', meta, new HostCopyError('antigravitySigningInSelectLater'))
    ).toEqual({
      id: '1',
      ok: false,
      error: {
        code: 'runtime_error',
        message: 'Antigravity is signing in. Select an account after it finishes.',
        data: { hostCopy: { code: 'antigravitySigningInSelectLater' } }
      },
      _meta: meta
    })
  })

  it('sends a keychain refusal with its code', () => {
    const response = mapRuntimeError(
      '2',
      meta,
      new AntigravityKeychainAccessError('antigravityKeychainUnanswered')
    )
    expect(response.error).toEqual({
      code: 'runtime_error',
      message: "The keychain didn't answer. Unlock it and try again.",
      data: { hostCopy: { code: 'antigravityKeychainUnanswered' } }
    })
  })
})
