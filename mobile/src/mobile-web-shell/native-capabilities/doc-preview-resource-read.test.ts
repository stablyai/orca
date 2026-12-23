import { expect, it } from 'vitest'
import { DocPreviewFileReadChunk } from '../../../../src/shared/rpc-contract/filesystem/files-params'
import { readMobileDocPreviewResource, resolveDocPreviewRange } from './doc-preview-resource-read'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'

it('bounds open and suffix media ranges without accepting malformed or unsatisfiable offsets', () => {
  expect(resolveDocPreviewRange('bytes=4-', 10)).toEqual({ start: 4, end: 9 })
  expect(resolveDocPreviewRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 })
  expect(resolveDocPreviewRange('bytes=7-9000000', 9000000)).toEqual({ start: 7, end: 2097158 })
  for (const range of [
    'bytes=1-2,4-5',
    'bytes=10-',
    'bytes=3-2',
    'bytes=-0',
    'bytes=-',
    'bytes=-999999999999999999'
  ]) {
    expect(resolveDocPreviewRange(range, 10)).toBeNull()
  }
})

it('requests streamHtml on chunk reads for entry documents above the whole-read text cap', async () => {
  const size = 12 * 1024 * 1024
  const chunks: { offset: number; length: number; streamHtml?: boolean }[] = []
  const client: UnvalidatedRpcRequestPort = {
    async sendRequest(method, params) {
      if (method === 'files.readDocPreview') {
        return {
          id: 'whole',
          ok: false,
          error: { code: 'runtime_error', message: 'file_too_large' }
        }
      }
      const chunk = DocPreviewFileReadChunk.parse(params)
      chunks.push(chunk)
      const length = Math.min(chunk.length, Math.max(0, size - chunk.offset))
      return {
        id: 'chunk',
        ok: true,
        result: {
          contentBase64: Buffer.alloc(length, 97).toString('base64'),
          bytesRead: length,
          size,
          mtimeMs: 1,
          ctimeMs: 1
        }
      }
    }
  }
  const response = await readMobileDocPreviewResource(
    client,
    {
      worktree: 'id:workspace',
      entryRelativePath: 'index.html',
      relativePath: 'index.html',
      implicitRootRelativePath: null,
      authorizedRootRelativePaths: []
    },
    {
      requestId: 'entry',
      grantId: '0123456789abcdef0123456789abcdef',
      relativePath: 'index.html',
      method: 'GET'
    },
    new AbortController().signal
  )
  expect(chunks).not.toHaveLength(0)
  expect(chunks.every((chunk) => chunk.streamHtml === true)).toBe(true)
  expect(response?.byteCount).toBe(size)
})

it('reads the entry in chunks when the host refuses the whole-file response size', async () => {
  const client: UnvalidatedRpcRequestPort = {
    async sendRequest(method, params) {
      if (method === 'files.readDocPreview') {
        return {
          id: 'whole',
          ok: false,
          error: { code: 'runtime_error', message: 'file_too_large' }
        }
      }
      const { offset, length } = DocPreviewFileReadChunk.parse(params)
      const bytes = Buffer.from('test')
      const chunk = bytes.subarray(offset, offset + length)
      return {
        id: 'chunk',
        ok: true,
        result: {
          contentBase64: chunk.toString('base64'),
          bytesRead: chunk.length,
          size: bytes.length,
          mtimeMs: 1,
          ctimeMs: 1
        }
      }
    }
  }
  expect(
    await readMobileDocPreviewResource(
      client,
      {
        worktree: 'id:workspace',
        entryRelativePath: 'index.html',
        relativePath: 'index.html',
        implicitRootRelativePath: null,
        authorizedRootRelativePaths: []
      },
      {
        requestId: 'entry',
        grantId: '0123456789abcdef0123456789abcdef',
        relativePath: 'index.html',
        method: 'GET'
      },
      new AbortController().signal
    )
  ).toEqual({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    byteCount: 4,
    contentBase64: 'dGVzdA=='
  })
})
