import { beforeEach, describe, expect, it, vi } from 'vitest'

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
  Platform: {
    get OS() {
      return 'ios'
    }
  },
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

import { Platform } from 'react-native'
import {
  documentViewParamsSchema,
  pdfViewParamsSchema,
  readBridgeNativeVerbCall
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { downloadMobileFileMedia } from '../../files/media/mobile-file-media-download'
import { createNativeHostFileHandoff } from '../host-file-handoff/native-host-file-handoff'
import { createNativeFileSharer } from '../file-sharing/native-file-share'
import { BridgeNativeVerbRefusedError } from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import type { MobileFilePreviewRpcSender } from '../../files/preview/mobile-file-preview-operations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'

const presentShare = vi.hoisted(() => vi.fn<(uri: string, mime: string) => Promise<void>>())
vi.mock('../../../modules/orca-mobile-web-shell/src/index', () => ({ shareFile: presentShare }))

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

  it('discards a cancelled binary share and hands off only the completed retry', async () => {
    using _platform = vi.spyOn(Platform, 'OS', 'get').mockReturnValue('android')
    presentShare.mockResolvedValue(undefined)
    const firstChunk = Promise.withResolvers<RpcResponse>()
    const chunkStarted = Promise.withResolvers<AbortSignal | undefined>()
    const chunk: RpcResponse = {
      id: 'chunk',
      ok: true,
      result: { contentBase64: 'AAEC', bytesRead: 3, eof: true }
    }
    let first = true
    const client = makeFakeRpcClient(async (method, _params, options) => {
      if (method === 'files.stat') {
        return { id: 'stat', ok: true, result: { size: 3, isDirectory: false, mtime: 1 } }
      }
      if (first) {
        first = false
        chunkStarted.resolve(options?.signal)
        return firstChunk.promise
      }
      return chunk
    })
    const share = createNativeFileSharer(
      () => client,
      () => true
    )
    const request = { action: 'open', worktreeId: 'wt-1', relativePath: 'dist/build.apk' }
    const pending = share.serve(request)
    const signal = await chunkStarted.promise
    await share.serve({ action: 'cancel' })
    expect(signal?.aborted).toBe(true)
    expect(fsState.files.size).toBe(0)

    firstChunk.resolve(chunk)
    await expect(pending).rejects.toThrow('Media download cancelled')
    expect(presentShare).not.toHaveBeenCalled()

    await share.serve(request)
    const uri = 'file:///cache/orca-file-share/run-2/build.apk'
    expect(fsState.files.get(uri)).toEqual([Uint8Array.of(0, 1, 2)])
    expect(presentShare.mock.calls).toEqual([
      [
        'content://test.FileSystemFileProvider/cached_expo_files/orca-file-share/run-2/build.apk',
        'application/octet-stream'
      ]
    ])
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
