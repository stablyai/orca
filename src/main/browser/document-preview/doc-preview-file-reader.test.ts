import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  callRuntimeEnvironment: vi.fn(),
  resolveEnvironment: vi.fn()
}))

vi.mock('../../ipc/runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: mocks.callRuntimeEnvironment
}))

vi.mock('../../ipc/runtime-environments/catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => '/user-data'
}))

vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: mocks.resolveEnvironment
}))

import { DOC_PREVIEW_FILE_CHANGED_MESSAGE } from '../../../shared/document-preview/doc-preview-file-access'
import {
  mintDocPreviewGrant,
  revokeAllDocPreviewGrants,
  revokeDocPreviewGrant
} from './doc-preview-grant-registry'
import { openGrantedDocPreviewMedia } from './doc-preview-granted-file-read'
import { readDocPreviewFile } from './doc-preview-file-reader'
import { streamDocPreviewHtml } from './doc-preview-ranged-read'

const ATTACHMENT_DIR = '/home/host/.local/share/orca/agent-session-attachments/item-1'
const ATTACHMENT_PATH = `${ATTACHMENT_DIR}/mock.html`

function grantedAttachmentGrant() {
  mocks.resolveEnvironment.mockResolvedValue({ pairingRevision: 'rev-1', createdAt: '1' })
  return mintDocPreviewGrant({
    owner: {
      kind: 'runtime',
      environmentId: 'env-remote',
      worktreeSelector: 'id:wt-1',
      worktreeRoot: '/srv/repo',
      fileAccess: 'terminal-artifact'
    },
    requestBase: ATTACHMENT_DIR,
    root: ATTACHMENT_DIR,
    entryRelativePath: 'mock.html',
    browserPageId: 'page-1'
  })
}

function mockGrantedAttachmentHost(options: {
  bytes: Buffer
  statSize?: number
  onChunk?: (callIndex: number, offset: number, length: number) => unknown
  onStat?: (callIndex: number) => { size?: number; mtime?: number; ctime?: number } | undefined
}) {
  let chunkCalls = 0
  let statCalls = 0
  mocks.callRuntimeEnvironment.mockImplementation(
    async (_root, _env, method: string, params: Record<string, unknown>) => {
      if (method === 'files.resolveTerminalPath') {
        const pathText = String(params.pathText)
        return {
          ok: true,
          result: {
            absolutePath: pathText,
            openTarget:
              pathText === ATTACHMENT_PATH
                ? { kind: 'absolute-file', grantId: 'grant-1', absolutePath: ATTACHMENT_PATH }
                : undefined
          }
        }
      }
      if (method === 'files.readTerminalArtifactPreview') {
        return { ok: false, error: { code: 'runtime_error', message: 'file_too_large' } }
      }
      if (method === 'files.statTerminalArtifact') {
        const callIndex = statCalls
        statCalls += 1
        const override = options.onStat?.(callIndex)
        return {
          ok: true,
          result: {
            size: override?.size ?? options.statSize ?? options.bytes.byteLength,
            isDirectory: false,
            mtime: override?.mtime ?? 1000,
            ctime: override?.ctime ?? 1000
          }
        }
      }
      if (method === 'files.readTerminalArtifactChunk') {
        const offset = Number(params.offset)
        const length = Number(params.length)
        const callIndex = chunkCalls
        chunkCalls += 1
        const override = options.onChunk?.(callIndex, offset, length)
        if (override !== undefined) {
          return override
        }
        const slice = options.bytes.subarray(offset, offset + length)
        return {
          ok: true,
          result: {
            contentBase64: slice.toString('base64'),
            bytesRead: slice.byteLength,
            eof: offset + slice.byteLength >= options.bytes.byteLength
          }
        }
      }
      throw new Error(`Unexpected RPC method: ${method}`)
    }
  )
}

describe('readDocPreviewFile granted remote fallback', () => {
  afterEach(() => {
    revokeAllDocPreviewGrants()
    vi.clearAllMocks()
  })

  it('pages a granted remote HTML file over 512 KiB in chunks and serves its full bytes', async () => {
    const html = Buffer.from(`<!doctype html><body>${'a'.repeat(900 * 1024)}</body>`, 'utf8')
    mockGrantedAttachmentHost({ bytes: html })

    const outcome = await readDocPreviewFile(grantedAttachmentGrant(), 'mock.html')

    expect(outcome).toEqual({
      ok: true,
      bytes: html,
      contentType: 'text/html; charset=utf-8'
    })
  })

  it('rejects a same-size rewrite between granted preview chunks', async () => {
    const html = Buffer.from(`<!doctype html><body>${'c'.repeat(900 * 1024)}</body>`, 'utf8')
    mockGrantedAttachmentHost({
      bytes: html,
      onStat: (callIndex) => (callIndex === 0 ? undefined : { mtime: 2000 })
    })

    expect(await readDocPreviewFile(grantedAttachmentGrant(), 'mock.html')).toEqual({
      ok: false,
      status: 404,
      reason: 'unreadable',
      message: DOC_PREVIEW_FILE_CHANGED_MESSAGE
    })
  })

  it('rejects a rewrite that lands after the second granted chunk', async () => {
    const html = Buffer.from(`<!doctype html><body>${'d'.repeat(900 * 1024)}</body>`, 'utf8')
    // stat 0 pins the file; the version checks after chunks 0 and 1 still see the original,
    // so only the post-chunk-2 check can catch this rewrite.
    mockGrantedAttachmentHost({
      bytes: html,
      onStat: (callIndex) => (callIndex < 3 ? undefined : { mtime: 2000 })
    })

    expect(await readDocPreviewFile(grantedAttachmentGrant(), 'mock.html')).toEqual({
      ok: false,
      status: 404,
      reason: 'unreadable',
      message: DOC_PREVIEW_FILE_CHANGED_MESSAGE
    })
  })

  it('rejects a rewrite during a streamed granted HTML read', async () => {
    const grant = grantedAttachmentGrant()
    mockGrantedAttachmentHost({
      bytes: Buffer.alloc(600 * 1024, 'a'),
      statSize: 12 * 1024 * 1024,
      // stat 0 pins; the check after the first streamed chunk (offset 0) still passes,
      // so only the check after chunk index 1 can catch this rewrite.
      onStat: (callIndex) => (callIndex < 2 ? undefined : { mtime: 2000 })
    })

    const file = await readDocPreviewFile(grant, 'mock.html')
    if (!file.ok || !('html' in file)) {
      throw new Error('Expected a streaming document')
    }
    const reader = streamDocPreviewHtml(
      grant,
      file.html,
      new AbortController().signal,
      () => {}
    ).getReader()
    expect((await reader.read()).done).toBe(false)
    await expect(reader.read()).rejects.toThrow(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
  })

  it('rejects a rewrite before a granted media chunk is delivered', async () => {
    const grant = grantedAttachmentGrant()
    mockGrantedAttachmentHost({
      bytes: Buffer.alloc(300 * 1024, 0x61),
      // stat 0 pins at open; the check after the first media chunk must catch the rewrite.
      onStat: (callIndex) => (callIndex === 0 ? undefined : { mtime: 2000 })
    })

    const source = await openGrantedDocPreviewMedia(
      grant,
      {
        environmentId: 'env-remote',
        worktree: 'id:wt-1',
        grantId: 'grant-1',
        absolutePath: `${ATTACHMENT_DIR}/mock.mp4`,
        expectedEnvironmentPairingRevision: 1
      },
      {
        firstRead: { offset: 0, length: 1 },
        signal: new AbortController().signal
      },
      { wake: true }
    )
    await expect(source.read(0, 1024)).rejects.toThrow(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
  })

  it('stops before delivering a chunk when the grant is revoked during its version check', async () => {
    // Streamed HTML keeps no bytes until read() resolves, so revoking inside the version
    // check (stat call 1, right after the first chunk) must still stop delivery of that chunk.
    const grant = grantedAttachmentGrant()
    let revokedInsideCheck = false
    mockGrantedAttachmentHost({
      bytes: Buffer.alloc(600 * 1024, 'a'),
      statSize: 12 * 1024 * 1024,
      onStat: (callIndex) => {
        if (callIndex === 1) {
          revokedInsideCheck = true
          revokeDocPreviewGrant(grant.id)
        }
        return undefined
      }
    })

    const file = await readDocPreviewFile(grant, 'mock.html')
    expect(revokedInsideCheck).toBe(true)
    // Revoking inside the first chunk's version check aborts the read before any bytes
    // are delivered; without the post-stat grant check this returned a streaming document.
    expect(file).toEqual({
      ok: false,
      status: 404,
      reason: 'unreadable',
      message: 'Not found'
    })
  })

  it('rejects a rewrite that changes only ctime between granted chunks', async () => {
    const html = Buffer.from(`<!doctype html><body>${'f'.repeat(900 * 1024)}</body>`, 'utf8')
    mockGrantedAttachmentHost({
      bytes: html,
      onStat: (callIndex) => (callIndex === 0 ? undefined : { ctime: 2000 })
    })

    expect(await readDocPreviewFile(grantedAttachmentGrant(), 'mock.html')).toEqual({
      ok: false,
      status: 404,
      reason: 'unreadable',
      message: DOC_PREVIEW_FILE_CHANGED_MESSAGE
    })
  })

  it('rejects a rewrite that changes only size between granted chunks', async () => {
    const html = Buffer.from(`<!doctype html><body>${'g'.repeat(900 * 1024)}</body>`, 'utf8')
    mockGrantedAttachmentHost({
      bytes: html,
      onStat: (callIndex) => (callIndex === 0 ? undefined : { size: html.byteLength + 1 })
    })

    expect(await readDocPreviewFile(grantedAttachmentGrant(), 'mock.html')).toEqual({
      ok: false,
      status: 404,
      reason: 'unreadable',
      message: DOC_PREVIEW_FILE_CHANGED_MESSAGE
    })
  })

  it('rejects a rewrite that lands only before the last granted chunk check', async () => {
    const html = Buffer.from(`<!doctype html><body>${'h'.repeat(900 * 1024)}</body>`, 'utf8')
    // 900 KiB pages in 4 chunks (256 KiB each): stats 0..4 pin and clear chunks 0..3;
    // changing mtime only from stat 4 onward means only the final chunk's check can catch it.
    mockGrantedAttachmentHost({
      bytes: html,
      onStat: (callIndex) => (callIndex < 4 ? undefined : { mtime: 2000 })
    })

    expect(await readDocPreviewFile(grantedAttachmentGrant(), 'mock.html')).toEqual({
      ok: false,
      status: 404,
      reason: 'unreadable',
      message: DOC_PREVIEW_FILE_CHANGED_MESSAGE
    })
  })

  it('does not stat again after the grant is revoked during a chunk read', async () => {
    // The version check must refuse before statting once revoked; revoking on the last chunk
    // (900 KiB pages in 4 chunks) means no later chunk's pre-check can mask a missing check.
    const grant = grantedAttachmentGrant()
    let revoked = false
    let statsAfterRevoke = 0
    mockGrantedAttachmentHost({
      bytes: Buffer.from(`<!doctype html><body>${'i'.repeat(900 * 1024)}</body>`, 'utf8'),
      onChunk: (callIndex) => {
        if (callIndex === 3) {
          revoked = true
          revokeDocPreviewGrant(grant.id)
        }
        return undefined
      },
      onStat: () => {
        if (revoked) {
          statsAfterRevoke += 1
        }
        return undefined
      }
    })

    expect(await readDocPreviewFile(grant, 'mock.html')).toEqual({
      ok: false,
      status: 404,
      reason: 'unreadable',
      message: 'Not found'
    })
    expect(revoked).toBe(true)
    expect(statsAfterRevoke).toBe(0)
  })

  it('does not open granted media after the grant is revoked during its first stat', async () => {
    // Revision 2 keeps this test's capability probe out of the shared cache key used by the
    // earlier media test (revision 1), so a missing post-stat grant check cannot hide behind it.
    const grant = grantedAttachmentGrant()
    let revoked = false
    let chunkReadsAfterRevoke = 0
    mockGrantedAttachmentHost({
      bytes: Buffer.alloc(300 * 1024, 0x61),
      onStat: (callIndex) => {
        if (callIndex === 0) {
          revoked = true
          revokeDocPreviewGrant(grant.id)
        }
        return undefined
      },
      onChunk: () => {
        if (revoked) {
          chunkReadsAfterRevoke += 1
        }
        return undefined
      }
    })

    await expect(
      openGrantedDocPreviewMedia(
        grant,
        {
          environmentId: 'env-remote',
          worktree: 'id:wt-1',
          grantId: 'grant-1',
          absolutePath: `${ATTACHMENT_DIR}/mock.mp4`,
          expectedEnvironmentPairingRevision: 2
        },
        {
          firstRead: { offset: 0, length: 1 },
          signal: new AbortController().signal
        },
        { wake: true }
      )
    ).rejects.toThrow('Not found')
    expect(chunkReadsAfterRevoke).toBe(0)
  })

  it('reports a revoked grant instead of file-changed when revoked during the first stat', async () => {
    // The first stat pins the size used for the empty/too-large branches; revoking inside it
    // must surface as Not found, not as a changed file. A zero-length file has no later
    // chunk check to mask a missing post-stat grant check.
    const grant = grantedAttachmentGrant()
    mockGrantedAttachmentHost({
      bytes: Buffer.alloc(0),
      onStat: (callIndex) => {
        if (callIndex === 0) {
          revokeDocPreviewGrant(grant.id)
        }
        return undefined
      }
    })

    expect(await readDocPreviewFile(grant, 'mock.html')).toEqual({
      ok: false,
      status: 404,
      reason: 'unreadable',
      message: 'Not found'
    })
  })

  it('stops paging on grant revocation, rejects mid-read changes, and sniffs binary text', async () => {
    const html = Buffer.from(`<!doctype html><body>${'b'.repeat(600 * 1024)}</body>`, 'utf8')

    const revokedGrant = grantedAttachmentGrant()
    let chunksAfterRevoke = 0
    mockGrantedAttachmentHost({
      bytes: html,
      onChunk: (callIndex) => {
        if (callIndex === 0) {
          revokeDocPreviewGrant(revokedGrant.id)
        } else {
          chunksAfterRevoke += 1
        }
        return undefined
      }
    })
    expect(await readDocPreviewFile(revokedGrant, 'mock.html')).toEqual({
      ok: false,
      status: 404,
      reason: 'unreadable',
      message: 'Not found'
    })
    expect(chunksAfterRevoke).toBe(0)

    mockGrantedAttachmentHost({
      bytes: html,
      onChunk: (callIndex) =>
        callIndex === 1
          ? { ok: false, error: { code: 'runtime_error', message: 'terminal_file_grant_stale' } }
          : undefined
    })
    expect(await readDocPreviewFile(grantedAttachmentGrant(), 'mock.html')).toEqual({
      ok: false,
      status: 404,
      reason: 'unreadable',
      message: DOC_PREVIEW_FILE_CHANGED_MESSAGE
    })

    const binary = Buffer.alloc(600 * 1024, 0x61)
    binary[16] = 0
    mockGrantedAttachmentHost({ bytes: binary })
    expect(await readDocPreviewFile(grantedAttachmentGrant(), 'mock.html')).toMatchObject({
      ok: false,
      status: 415,
      reason: 'unsupported-asset'
    })
  })

  it('discards a large HTML stream’s in-flight chunk when its grant is revoked', async () => {
    const grant = grantedAttachmentGrant()
    mockGrantedAttachmentHost({
      bytes: Buffer.alloc(600 * 1024, 'a'),
      statSize: 12 * 1024 * 1024,
      onChunk: (index) => {
        if (index === 1) {
          revokeDocPreviewGrant(grant.id)
        }
      }
    })

    const file = await readDocPreviewFile(grant, 'mock.html')
    if (!file.ok || !('html' in file)) {
      throw new Error('Expected a streaming document')
    }
    const reader = streamDocPreviewHtml(
      grant,
      file.html,
      new AbortController().signal,
      () => {}
    ).getReader()
    expect((await reader.read()).done).toBe(false)
    await expect(reader.read()).rejects.toThrow('Not found')
  })

  it('returns too-large on old hosts without chunk reads', async () => {
    mockGrantedAttachmentHost({
      bytes: Buffer.alloc(600 * 1024, 'x'),
      onChunk: () => ({
        ok: false,
        error: {
          code: 'method_not_found',
          message: 'Unknown method: files.readTerminalArtifactChunk'
        }
      })
    })

    expect(await readDocPreviewFile(grantedAttachmentGrant(), 'mock.html')).toMatchObject({
      ok: false,
      status: 413,
      reason: 'too-large'
    })
  })
})
