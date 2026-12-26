import { afterEach, describe, expect, it, vi } from 'vitest'

const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: toastMocks
}))
import { TERMINAL_PATH_ABSOLUTE_FILES_RUNTIME_CAPABILITY } from '../../../../../shared/terminal/runtime-terminal-file-path'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { DocPreviewGrantLocation } from '@/lib/browser/documents/doc-preview-grants'
import {
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall,
  runtimeEnvironmentTransportCall,
  type RuntimeRpcRequest
} from '@/runtime/files/runtime-file-client-test-harness'
import { readDocPreviewArtifactRequest } from './doc-preview-artifact-share'
import { isRecord } from '#shared/validation/record'

installRuntimeFileClientEnvironment()

const META = { runtimeId: 'remote-demo' }
const PREVIEW_CAP = 512 * 1024
const SOURCE_KEY = 'demo-source-key'

const ok = (result: unknown): unknown => ({ id: 'rpc', ok: true, result, _meta: META })
const fail = (code: string, message: string): unknown => ({
  id: 'rpc',
  ok: false,
  error: { code, message },
  _meta: META
})

function htmlBytes(targetLength: number): Buffer {
  const unit = '<section><p>café summary 🚀</p></section>\n'
  const repeated = unit.repeat(Math.floor(targetLength / Buffer.byteLength(unit)))
  const pad = Math.max(0, targetLength - Buffer.byteLength(repeated))
  return Buffer.from(`${repeated}${'x'.repeat(pad)}`, 'utf8')
}

function asParams(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function sliceChunk(
  params: Record<string, unknown>,
  bytes: Buffer
): { contentBase64: string; bytesRead: number; eof: boolean } {
  const offset = Number(params.offset)
  const length = Number(params.length)
  const slice = bytes.subarray(offset, offset + length)
  return {
    contentBase64: slice.toString('base64'),
    bytesRead: slice.length,
    eof: offset + slice.length >= bytes.length
  }
}

function terminalArtifactLocation(
  dir: string,
  fileName: string
): {
  location: DocPreviewGrantLocation
  filePath: string
} {
  return {
    filePath: `${dir}/${fileName}`,
    location: {
      owner: {
        kind: 'runtime',
        environmentId: 'env-remote-demo',
        worktreeSelector: 'id:wt-demo',
        worktreeRoot: '/srv/demo-repo',
        fileAccess: 'terminal-artifact'
      },
      requestBase: dir,
      root: dir,
      entryRelativePath: fileName
    }
  }
}

function mockTerminalArtifactHost(options: {
  canonicalBase: string
  canonicalFile: string | null
  bytes?: Buffer
  statSize?: number
  binaryError?: boolean
  onReadPreview?: () => void
}): void {
  runtimeEnvironmentTransportCall.mockImplementation((args: RuntimeRpcRequest) => {
    if (args.method === 'status.get') {
      return Promise.resolve(
        ok({
          runtimeId: 'remote-demo',
          runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
          minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
          capabilities: [TERMINAL_PATH_ABSOLUTE_FILES_RUNTIME_CAPABILITY]
        })
      )
    }
    return runtimeEnvironmentCall(args)
  })
  runtimeEnvironmentCall.mockImplementation(({ method, params }: RuntimeRpcRequest) => {
    const record = asParams(params)
    if (method === 'files.resolveTerminalPath') {
      const pathText = String(record.pathText)
      if (!pathText.endsWith('.html')) {
        return Promise.resolve(
          ok({
            worktree: 'wt-demo',
            relativePath: null,
            absolutePath: options.canonicalBase,
            exists: true,
            isDirectory: true
          })
        )
      }
      if (!options.canonicalFile) {
        return Promise.resolve(
          ok({
            worktree: 'wt-demo',
            relativePath: null,
            absolutePath: pathText,
            exists: false,
            isDirectory: false
          })
        )
      }
      return Promise.resolve(
        ok({
          worktree: 'wt-demo',
          relativePath: null,
          absolutePath: options.canonicalFile,
          exists: true,
          isDirectory: false,
          openTarget: {
            kind: 'absolute-file',
            provider: 'local',
            absolutePath: options.canonicalFile,
            grantId: 'grant-demo'
          }
        })
      )
    }
    if (method === 'files.readTerminalArtifactPreview') {
      options.onReadPreview?.()
      if (options.binaryError) {
        return Promise.resolve(fail('runtime_error', 'binary_file'))
      }
      const bytes = options.bytes ?? Buffer.alloc(0)
      if (bytes.byteLength > PREVIEW_CAP || (options.statSize ?? 0) > PREVIEW_CAP) {
        return Promise.resolve(fail('runtime_error', 'file_too_large'))
      }
      return Promise.resolve(ok({ content: bytes.toString('utf8'), isBinary: false }))
    }
    if (method === 'files.statTerminalArtifact') {
      const bytes = options.bytes ?? Buffer.alloc(0)
      return Promise.resolve(
        ok({
          size: options.statSize ?? bytes.byteLength,
          isDirectory: false,
          mtime: 2000,
          ctime: 2000
        })
      )
    }
    if (method === 'files.readTerminalArtifactChunk') {
      return Promise.resolve(ok(sliceChunk(record, options.bytes ?? Buffer.alloc(0))))
    }
    return Promise.reject(new Error(`Unexpected RPC method: ${method}`))
  })
}

describe('HTML preview artifact sharing', () => {
  afterEach(() => {
    toastMocks.error.mockReset()
    toastMocks.success.mockReset()
    vi.restoreAllMocks()
  })

  it('shares /tmp and symlinked terminal-artifact HTML files when canonical paths stay inside canonical requestBase', async () => {
    const bytes = htmlBytes(600 * 1024)
    const { location, filePath } = terminalArtifactLocation('/tmp/preview-demo', 'latest.html')
    mockTerminalArtifactHost({
      canonicalBase: '/private/tmp/preview-demo',
      canonicalFile: '/private/tmp/preview-demo/report-v2.html',
      bytes
    })

    const request = await readDocPreviewArtifactRequest(location, filePath, SOURCE_KEY)

    expect(request.fileName).toBe('latest.html')
    expect(Buffer.from(request.content, 'utf8').equals(bytes)).toBe(true)
  })

  it('refuses access outside the preview grant, including symlinks escaping requestBase', async () => {
    let previewReads = 0
    const { location, filePath } = terminalArtifactLocation('/tmp/preview-demo', 'escape.html')
    mockTerminalArtifactHost({
      canonicalBase: '/private/tmp/preview-demo',
      canonicalFile: '/etc/demo-secret.html',
      onReadPreview: () => {
        previewReads += 1
      }
    })

    await expect(
      readDocPreviewArtifactRequest(location, filePath, SOURCE_KEY)
    ).rejects.toMatchObject({ code: 'unreadable', cause: { code: 'outside_grant_root' } })
    await expect(
      readDocPreviewArtifactRequest(location, '/tmp/preview-demo/sibling.html', SOURCE_KEY)
    ).rejects.toMatchObject({ code: 'unreadable', cause: { code: 'outside_grant_root' } })
    expect(previewReads).toBe(0)
  })

  it('refuses symlinks into NFC/NFD sibling directories without Unicode folding', async () => {
    let previewReads = 0
    const nfcDir = '/tmp/caf\u00e9'
    const nfdDir = '/tmp/cafe\u0301'
    const { location, filePath } = terminalArtifactLocation(nfcDir, 'report.html')
    mockTerminalArtifactHost({
      canonicalBase: nfcDir,
      canonicalFile: `${nfdDir}/secret.html`,
      onReadPreview: () => {
        previewReads += 1
      }
    })

    await expect(
      readDocPreviewArtifactRequest(location, filePath, SOURCE_KEY)
    ).rejects.toMatchObject({ code: 'unreadable', cause: { code: 'outside_grant_root' } })
    expect(previewReads).toBe(0)
  })

  it('refuses symlinks into Windows case-only sibling directories', async () => {
    let previewReads = 0
    const location: DocPreviewGrantLocation = {
      owner: {
        kind: 'runtime',
        environmentId: 'env-remote-demo',
        worktreeSelector: 'id:wt-demo',
        worktreeRoot: 'C:\\srv\\demo-repo',
        fileAccess: 'terminal-artifact'
      },
      requestBase: 'C:\\tmp\\k',
      root: 'C:\\tmp\\k',
      entryRelativePath: 'report.html'
    }
    mockTerminalArtifactHost({
      canonicalBase: 'C:\\tmp\\k',
      canonicalFile: 'C:\\tmp\\K\\secret.html',
      onReadPreview: () => {
        previewReads += 1
      }
    })

    await expect(
      readDocPreviewArtifactRequest(location, 'C:\\tmp\\k\\report.html', SOURCE_KEY)
    ).rejects.toMatchObject({ code: 'unreadable', cause: { code: 'outside_grant_root' } })
    expect(previewReads).toBe(0)
  })
})
