import { expect, it } from 'vitest'
import { REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES } from '../../../../../shared/remote-runtime/remote-runtime-memory-limits'
import { assertRemoteWriteFitsOneRequest } from './runtime-file-mutation-client'

/** ASCII whose JSON encoding is exactly `bytes` long (two quote bytes around the text). */
function textOfJsonBytes(bytes: number): string {
  return 'a'.repeat(bytes - 2)
}

it('rounds the refused size up and the limit down at the boundary', () => {
  expect(() =>
    assertRemoteWriteFitsOneRequest(textOfJsonBytes(REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES))
  ).not.toThrow()
  expect(() =>
    assertRemoteWriteFitsOneRequest(
      textOfJsonBytes(REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES + 1)
    )
  ).toThrow('File is too large to save to a remote Quibo server (721 KB; the limit is 720 KB).')
  expect(() => assertRemoteWriteFitsOneRequest(textOfJsonBytes(1.5 * 1024 * 1024 + 1))).toThrow(
    'File is too large to save to a remote Quibo server (1.6 MB; the limit is 720 KB).'
  )
})
