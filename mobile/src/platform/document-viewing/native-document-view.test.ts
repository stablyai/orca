import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

const fsState = vi.hoisted(() => {
  let runSeq = 0
  const files = new Map<string, Uint8Array[]>()
  const deleted: string[] = []
  return {
    reset() {
      runSeq = 0
      files.clear()
      deleted.length = 0
    },
    nextFolder(name: string) {
      const prefix = `file:///cache/${name}/`
      for (const uri of files.keys()) {
        if (uri.startsWith(prefix)) {
          files.delete(uri)
        }
      }
      runSeq += 1
      return `${prefix}run-${runSeq}`
    },
    files,
    deleted
  }
})

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

vi.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useNavigation: () => ({ isFocused: () => true })
}))

vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: null })
}))

vi.mock('expo-file-system', () => {
  class MockFile {
    readonly uri: string
    readonly contentUri: string
    readonly name: string
    constructor(dir: { uri: string }, name: string) {
      this.name = name
      this.uri = `${dir.uri}/${name}`
      this.contentUri = `content://test.FileSystemFileProvider/cached_expo_files/${this.uri.slice('file:///cache/'.length)}`
    }
    get exists(): boolean {
      return fsState.files.has(this.uri)
    }
    create(): void {
      fsState.files.set(this.uri, [])
    }
    open() {
      return {
        writeBytes: async (bytes: Uint8Array) => {
          fsState.files.get(this.uri)?.push(bytes)
        },
        writeBytesSync: (bytes: Uint8Array) => {
          fsState.files.get(this.uri)?.push(bytes)
        },
        close: () => {}
      }
    }
    delete(): void {
      fsState.files.delete(this.uri)
      fsState.deleted.push(this.uri)
    }
    async copy(destination: MockFile): Promise<void> {
      const existing = fsState.files.get(this.uri)
      if (!existing) {
        throw new Error('source missing')
      }
      fsState.files.set(destination.uri, [...existing])
    }
  }
  class MockDirectory {
    readonly uri: string
    constructor(parent: { uri: string }, name: string) {
      this.uri = `${parent.uri}/${name}`
    }
    get exists(): boolean {
      return false
    }
    create(): void {}
    delete(): void {}
  }
  return {
    File: MockFile,
    Directory: MockDirectory,
    Paths: { cache: { uri: 'file:///cache' } }
  }
})

vi.mock('../media-picking/native-media-device', () => ({
  freshCacheFolder: (name: string) => ({ uri: fsState.nextFolder(name) }),
  discardUnreturnedMediaFile: (file: { delete: () => void }) => {
    file.delete()
  }
}))

import { readBridgeNativeVerbCall } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import {
  documentViewParamsSchema,
  pdfViewParamsSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-host-file-verbs'
import { downloadMobileFileMedia } from '../../files/media/mobile-file-media-download'
import { createNativeHostFileHandoff } from '../host-file-handoff/native-host-file-handoff'
import { BridgeNativeVerbRefusedError } from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import type { MobileFilePreviewRpcSender } from '../../files/preview/mobile-file-preview-operations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'

function makeFakeRpcClient(sendRequest: MobileFilePreviewRpcSender['sendRequest']): RpcClient {
  return {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    getGeneration: () => 1,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

describe('document bridge verb schema boundary', () => {
  it('accepts allowlisted Office extensions case-insensitively and rejects traversal or non-Office paths', () => {
    for (const relativePath of [
      'docs/report.docx',
      'decks/Q4.PPTX',
      'sheets/budget.xlsx',
      'legacy/notes.doc',
      'legacy/slides.ppt',
      'legacy/data.xls'
    ]) {
      expect(
        documentViewParamsSchema.safeParse({ action: 'open', worktreeId: 'wt-1', relativePath })
          .success
      ).toBe(true)
    }

    for (const relativePath of [
      'spec.pdf',
      'index.html',
      '.docx',
      '../secret.docx',
      'docs/../secret.docx',
      '/etc/report.docx',
      'C:\\Users\\report.docx',
      'docs/report\0.docx'
    ]) {
      expect(
        documentViewParamsSchema.safeParse({ action: 'open', worktreeId: 'wt-1', relativePath })
          .success
      ).toBe(false)
    }

    // Legacy PDF verb stays PDF-only for mixed-version shells.
    expect(
      pdfViewParamsSchema.safeParse({
        action: 'open',
        worktreeId: 'wt-1',
        relativePath: 'spec.pdf'
      }).success
    ).toBe(true)
    expect(
      pdfViewParamsSchema.safeParse({
        action: 'open',
        worktreeId: 'wt-1',
        relativePath: 'report.docx'
      }).success
    ).toBe(false)

    // A chat attachment opens only from the host's attachment store, and only as its verb's type.
    const store = '/Users/me/Library/agent-session-attachments/12345678-1234-1234-1234-123456789abc'
    const attachment = (attachmentPath: string) => ({ action: 'open', attachmentPath })
    expect(pdfViewParamsSchema.safeParse(attachment(`${store}/spec.pdf`)).success).toBe(true)
    expect(documentViewParamsSchema.safeParse(attachment(`${store}/deck.pptx`)).success).toBe(true)
    for (const attachmentPath of [
      '/Users/me/Downloads/spec.pdf',
      `${store}/../../secrets/spec.pdf`,
      `${store}/deck.pptx`
    ]) {
      expect(pdfViewParamsSchema.safeParse(attachment(attachmentPath)).success).toBe(false)
    }

    // Ungranted shells refuse native.document.view explicitly without touching native.pdf.view.
    expect(
      readBridgeNativeVerbCall({
        method: 'native.document.view',
        granted: ['native.pdf.view'],
        params: { action: 'open', worktreeId: 'wt-1', relativePath: 'report.docx' }
      })
    ).toMatchObject({ ok: false, refusal: 'ungranted' })
  })
})

describe('createNativeHostFileHandoff cache reuse, invalidation and failure handling', () => {
  beforeEach(() => {
    fsState.reset()
  })

  it('reuses cached files across page sessions and share, invalidates on same-size mtime change, and keeps file across transient presenter error', async () => {
    const rev1 = Buffer.from('0123456789').toString('base64')
    const rev2 = Buffer.from('abcdefghij').toString('base64')
    let mtime = 1000
    let body = rev1
    let chunkReads = 0

    const client = makeFakeRpcClient(
      vi.fn<MobileFilePreviewRpcSender['sendRequest']>(
        async (method: string): Promise<RpcResponse> => {
          if (method === 'files.stat') {
            return {
              id: 's',
              ok: true,
              result: { size: 10, isDirectory: false, mtime, ctime: 900 }
            }
          }
          chunkReads += 1
          return {
            id: 'c',
            ok: true,
            result: { contentBase64: body, bytesRead: 10, eof: true }
          }
        }
      )
    )

    const presented: string[] = []
    let nextPresentError: Error | null = null
    const makeViewer = () =>
      createNativeHostFileHandoff({
        folder: 'orca-document',
        noun: 'document',
        outdatedHostCode: 'native_file_host_outdated',
        allowEmpty: false,
        readClient: () => client,
        isFocused: () => true,
        present: async (uri) => {
          if (nextPresentError) {
            const err = nextPresentError
            nextPresentError = null
            throw err
          }
          presented.push(uri)
        }
      })

    const request = { worktreeId: 'wt-1', relativePath: 'docs/report.docx' }

    // Cold open downloads once.
    await makeViewer().open(request)
    expect(chunkReads).toBe(1)
    expect(presented).toEqual(['file:///cache/orca-document/run-1/report.docx'])

    // Recreated viewer (new page session) reuses the cached file with zero chunk reads.
    await makeViewer().open(request)
    expect(chunkReads).toBe(1)

    // Sharing the just-viewed file copies locally into orca-file-share with zero chunk reads so preview eviction cannot break Share.
    const shared: string[] = []
    await createNativeHostFileHandoff({
      folder: 'orca-file-share',
      noun: 'file',
      outdatedHostCode: 'native_file_host_outdated',
      allowEmpty: true,
      readClient: () => client,
      isFocused: () => true,
      present: async (uri) => {
        shared.push(uri)
      }
    }).open(request)
    expect(chunkReads).toBe(1)
    expect(shared).toEqual(['file:///cache/orca-file-share/run-2/report.docx'])

    // Opening another document evicts orca-document, while the Share copy retains the original bytes.
    await makeViewer().open({ worktreeId: 'wt-1', relativePath: 'docs/other.docx' })
    expect(fsState.files.has('file:///cache/orca-document/run-1/report.docx')).toBe(false)
    expect(
      Buffer.concat(
        fsState.files.get('file:///cache/orca-file-share/run-2/report.docx') ?? []
      ).toString()
    ).toBe('0123456789')
    // Restore report.docx in orca-document from orca-file-share with zero additional chunk reads.
    await makeViewer().open(request)
    expect(chunkReads).toBe(2)

    // Transient presentation error (e.g. Quick Look busy) preserves the cached file for Retry.
    nextPresentError = new Error('Another screen is already being presented')
    await expect(makeViewer().open(request)).rejects.toThrow(
      'Another screen is already being presented'
    )
    expect(fsState.deleted).toEqual([])
    await makeViewer().open(request)
    expect(chunkReads).toBe(2)

    // Same-size file with a newer mtime invalidates cache and re-downloads.
    mtime = 2000
    body = rev2
    await makeViewer().open(request)
    expect(chunkReads).toBe(3)
    expect(presented.at(-1)).toBe('file:///cache/orca-document/run-5/report.docx')

    // Viewer refusal leaves the verified bytes in cache so Share can copy locally without re-downloading.
    nextPresentError = new BridgeNativeVerbRefusedError(
      'native_document_no_viewer',
      'No installed app opens this document'
    )
    await expect(makeViewer().open(request)).rejects.toThrow('No installed app opens this document')
    expect(fsState.deleted).toEqual([])

    // Hosts omitting ctime (e.g. older SSH stat) skip cache reuse rather than risking same-size stale bytes.
    const noCtimeClient = makeFakeRpcClient(
      vi.fn<MobileFilePreviewRpcSender['sendRequest']>(
        async (method: string): Promise<RpcResponse> => {
          if (method === 'files.stat') {
            return { id: 's', ok: true, result: { size: 10, isDirectory: false, mtime } }
          }
          chunkReads += 1
          return { id: 'c', ok: true, result: { contentBase64: body, bytesRead: 10, eof: true } }
        }
      )
    )
    const noCtimeViewer = createNativeHostFileHandoff({
      folder: 'orca-document',
      noun: 'document',
      outdatedHostCode: 'native_file_host_outdated',
      allowEmpty: false,
      readClient: () => noCtimeClient,
      isFocused: () => true,
      present: async () => {}
    })
    await noCtimeViewer.open(request)
    await noCtimeViewer.open(request)
    expect(chunkReads).toBe(5)
  })

  it('passes AbortSignal to RPC requests and disposes the active sink immediately on abort', async () => {
    const controller = new AbortController()
    let receivedSignal: AbortSignal | undefined
    let disposed = 0
    let releaseChunk: (() => void) | undefined

    const client: MobileFilePreviewRpcSender = {
      sendRequest: vi.fn<MobileFilePreviewRpcSender['sendRequest']>(
        (method: string, _params?: unknown, options?: SendRequestOptions): Promise<RpcResponse> => {
          receivedSignal = options?.signal
          if (method === 'files.stat') {
            return Promise.resolve({
              id: 's',
              ok: true,
              result: { size: 10, isDirectory: false, mtime: 1000 }
            })
          }
          return new Promise<RpcResponse>((resolve) => {
            releaseChunk = () =>
              resolve({
                id: 'c',
                ok: true,
                result: {
                  contentBase64: Buffer.from('hello-docx').toString('base64'),
                  bytesRead: 10,
                  eof: true
                }
              })
          })
        }
      )
    }

    const promise = downloadMobileFileMedia(
      client,
      { worktreeId: 'wt-1', relativePath: 'report.docx' },
      () => ({
        append: () => {},
        finish: () => 'file:///cache/report.docx',
        dispose: () => {
          disposed += 1
        }
      }),
      controller.signal,
      () => {}
    )

    // Wait for stat to finish and chunk request to enter flight.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(receivedSignal).toBe(controller.signal)
    expect(disposed).toBe(0)

    controller.abort()
    expect(disposed).toBe(1)

    releaseChunk?.()
    await expect(promise).rejects.toThrow('Media download cancelled')
    expect(disposed).toBe(1)
  })
})

const grantIdSchema = z.looseObject({ grantId: z.string().optional() })

describe('files outside the workspace (terminal artifacts)', () => {
  beforeEach(() => {
    fsState.reset()
  })

  const artifact = {
    worktreeId: 'wt-1',
    absolutePath: '/Users/me/Downloads/report.pdf',
    grantId: 'grant-old',
    pathText: '~/Downloads/report.pdf'
  }

  it('admits granted absolute paths only for the verb that opens their type', () => {
    const open = (file: Record<string, unknown>) => ({ action: 'open', terminalArtifact: file })
    expect(pdfViewParamsSchema.safeParse(open(artifact)).success).toBe(true)
    expect(
      pdfViewParamsSchema.safeParse(
        open({ ...artifact, absolutePath: 'C:\\Users\\me\\report.pdf' })
      ).success
    ).toBe(true)
    expect(
      documentViewParamsSchema.safeParse(open({ ...artifact, absolutePath: '/Users/me/deck.pptx' }))
        .success
    ).toBe(true)
    for (const file of [
      { ...artifact, absolutePath: 'Downloads/report.pdf' },
      { ...artifact, absolutePath: '/Users/me/notes.txt' },
      { ...artifact, absolutePath: '/Users/me/report\0.pdf' },
      { ...artifact, grantId: '' },
      { ...artifact, readOnly: true }
    ]) {
      expect(pdfViewParamsSchema.safeParse(open(file)).success).toBe(false)
    }
    expect(documentViewParamsSchema.safeParse(open(artifact)).success).toBe(false)
  })

  function artifactHost(options: {
    grants: Map<string, 'live' | 'stale'>
    renewTo?: string
    /** The file is rewritten once stat answers, so later reads find the grant stale. */
    rewrittenAfterStat?: boolean
  }) {
    const calls: { method: string; grantId?: string }[] = []
    const body = Buffer.from('%PDF-1.7!').toString('base64')
    const size = Buffer.from(body, 'base64').byteLength
    const refuse = (grantId: string): RpcResponse | null => {
      const grant = options.grants.get(grantId)
      if (!grant) {
        return {
          id: 'r',
          ok: false,
          error: { code: 'runtime_error', message: 'terminal_file_grant_expired' }
        }
      }
      return grant === 'stale'
        ? {
            id: 'r',
            ok: false,
            error: { code: 'runtime_error', message: 'terminal_file_grant_stale' }
          }
        : null
    }
    const client = makeFakeRpcClient(
      vi.fn<MobileFilePreviewRpcSender['sendRequest']>(
        async (method: string, params?: unknown): Promise<RpcResponse> => {
          const grantId = grantIdSchema.parse(params).grantId
          calls.push({ method, grantId })
          if (method === 'files.resolveTerminalPath') {
            if (!options.renewTo) {
              return { id: 'p', ok: false, error: { code: 'runtime_error', message: 'gone' } }
            }
            options.grants.set(options.renewTo, 'live')
            return {
              id: 'p',
              ok: true,
              result: {
                worktree: 'wt-1',
                relativePath: null,
                absolutePath: artifact.absolutePath,
                exists: true,
                isDirectory: false,
                openTarget: {
                  kind: 'absolute-file',
                  provider: 'local',
                  absolutePath: artifact.absolutePath,
                  grantId: options.renewTo
                }
              }
            }
          }
          const refusal = refuse(grantId ?? '')
          if (refusal) {
            return refusal
          }
          if (method === 'files.statTerminalArtifact') {
            if (options.rewrittenAfterStat && grantId) {
              options.grants.set(grantId, 'stale')
            }
            return {
              id: 's',
              ok: true,
              result: { size, isDirectory: false, mtime: 1000, ctime: 900 }
            }
          }
          return { id: 'c', ok: true, result: { contentBase64: body, bytesRead: size, eof: true } }
        }
      )
    )
    const presented: string[] = []
    const viewer = createNativeHostFileHandoff({
      folder: 'orca-pdf',
      noun: 'PDF',
      outdatedHostCode: 'native_pdf_host_outdated',
      allowEmpty: false,
      readClient: () => client,
      isFocused: () => true,
      present: async (uri) => {
        presented.push(uri)
      }
    })
    return { calls, presented, viewer }
  }

  it('renews an expired grant once and keeps using the renewed one for the same page grant', async () => {
    const host = artifactHost({ grants: new Map(), renewTo: 'grant-new' })
    await host.viewer.open({ terminalArtifact: artifact })
    expect(host.presented).toEqual(['file:///cache/orca-pdf/run-1/report.pdf'])
    expect(host.calls.filter((call) => call.method === 'files.resolveTerminalPath')).toHaveLength(1)

    // The page still holds grant-old; the shell goes straight to grant-new and reuses the staged copy.
    host.calls.length = 0
    await host.viewer.open({ terminalArtifact: artifact })
    expect(host.calls).toEqual([{ method: 'files.statTerminalArtifact', grantId: 'grant-new' }])
    expect(host.presented).toHaveLength(2)
  })

  it('reports a grant that cannot be renewed as an expired link, not a retryable failure', async () => {
    const host = artifactHost({ grants: new Map() })
    await expect(host.viewer.open({ terminalArtifact: artifact })).rejects.toMatchObject({
      code: 'native_file_link_expired'
    })
    expect(host.presented).toEqual([])
  })

  it('reports a stale grant the host will not renew as an expired link, since Retry would resend it', async () => {
    const host = artifactHost({ grants: new Map([['grant-old', 'stale']]) })
    await expect(host.viewer.open({ terminalArtifact: artifact })).rejects.toMatchObject({
      code: 'native_file_link_expired'
    })
  })

  it('reports a grant gone stale mid-download as a changed file the user can retry', async () => {
    const host = artifactHost({
      grants: new Map([['grant-old', 'live']]),
      rewrittenAfterStat: true
    })
    await expect(host.viewer.open({ terminalArtifact: artifact })).rejects.toMatchObject({
      code: 'native_file_changed'
    })
    expect(host.presented).toEqual([])
  })

  it('stages a host file name that would read as a path under a safe name', async () => {
    const host = artifactHost({ grants: new Map([['grant-old', 'live']]) })
    await host.viewer.open({
      terminalArtifact: { ...artifact, absolutePath: '/Users/me/a\\b\u0007.pdf' }
    })
    expect(host.presented).toEqual(['file:///cache/orca-pdf/run-1/a_b_.pdf'])
  })
})
