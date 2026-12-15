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
