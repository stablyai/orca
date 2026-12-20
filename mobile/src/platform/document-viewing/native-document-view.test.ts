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
    deleted,
    shareFile: vi.fn(async (_uri: string, _mime: string) => {})
  }
})

vi.mock('../../../modules/orca-mobile-web-shell/src/index', () => ({
  shareFile: fsState.shareFile
}))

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

import {
  documentViewParamsSchema,
  pdfViewParamsSchema,
  readBridgeNativeVerbCall
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import {
  BRIDGE_ATTACHMENT_FILE_SHARE_GRANT,
  BRIDGE_SHELL_GRANTS
} from '../../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import {
  bridgeSessionGrants,
  grantsForRoute,
  MOBILE_WEB_SHELL_GRANTS,
  routeViewOf
} from '../../mobile-web-shell/routing/page-route-policy'
import { servedHere } from '../../navigation/route-handoff.web'
import { createNativeFileSharer } from '../file-sharing/native-file-share'
import { downloadMobileFileMedia } from '../../files/media/mobile-file-media-download'
import { createNativeHostFileHandoff } from '../host-file-handoff/native-host-file-handoff'
import { createNativeVerbServer } from '../../mobile-web-shell/native-capabilities/bridge-host-native-verbs'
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

it('stages the exact ZIP bytes under the attachment basename for the native share sheet', async () => {
  fsState.reset()
  // A valid empty ZIP with an end-of-central-directory record.
  const zip = Buffer.from('504b0506000000000000000000000000000000000000', 'hex')
  const client = makeFakeRpcClient(async (method) => {
    if (method === 'status.get') {
      return {
        id: 'status',
        ok: true,
        result: { capabilities: ['native-chat.text-attachment-read.v1'] }
      }
    }
    if (method !== 'agentSessionAttachment.readTextChunk') {
      throw new Error(`Unexpected RPC: ${method}`)
    }
    return {
      id: 'range',
      ok: true,
      result: {
        bytesRead: zip.length,
        contentBase64: zip.toString('base64'),
        snapshot: '0'.repeat(64),
        size: zip.length,
        eof: true
      }
    }
  })
  const share = createNativeFileSharer(
    () => client,
    () => true
  )
  await share.serve({
    action: 'open',
    attachmentPath:
      '/profile/agent-session-attachments/12345678-1234-1234-1234-123456789abc/release notes.zip'
  })
  const uri = 'file:///cache/orca-file-share/run-1/release notes.zip'
  expect(fsState.shareFile).toHaveBeenLastCalledWith(uri, 'application/zip')
  expect(Buffer.concat(fsState.files.get(uri) ?? []).equals(zip)).toBe(true)
})

it('separates route authorization from shell compatibility across host-area navigation and preview contexts', async () => {
  const zipAttachment =
    '/profile/agent-session-attachments/12345678-1234-1234-1234-123456789abc/release notes.zip'
  // Shell compatibility is per-route via MOBILE_WEB_SHELL_GRANTS, never globally granted to every page.
  expect(BRIDGE_SHELL_GRANTS).not.toContain(BRIDGE_ATTACHMENT_FILE_SHARE_GRANT)
  expect(MOBILE_WEB_SHELL_GRANTS).toContain(BRIDGE_ATTACHMENT_FILE_SHARE_GRANT)

  const routes = [
    {
      pathname: '/h/[hostId]',
      grants: ['navigate'],
      canOwnHostArea: true as const,
      canOwnHostAreaAcrossLayouts: true as const
    },
    {
      pathname: '/h/[hostId]/files/[worktreeId]',
      grants: ['navigate'],
      optionalGrants: ['native.file.share']
    },
    {
      pathname: '/h/[hostId]/files/preview/[worktreeId]',
      grants: ['navigate'],
      optionalGrants: ['native.file.share', BRIDGE_ATTACHMENT_FILE_SHARE_GRANT]
    },
    {
      pathname: '/h/[hostId]/session/[worktreeId]',
      grants: ['navigate'],
      optionalGrants: ['native.file.share']
    }
  ]

  // Host-root documents keep Home Chat and Files in-document without widening them to chat ZIP export,
  // and hand off attachment previews to their dedicated route session.
  const hostArea = routeViewOf(routes, '/h/host-1', true)
  expect(hostArea.ownsHostArea).toBe(true)
  expect(hostArea.routeGrants).toContain('native.file.share')
  expect(hostArea.routeGrants).not.toContain(BRIDGE_ATTACHMENT_FILE_SHARE_GRANT)
  const hostAreaGranted = bridgeSessionGrants({ params: undefined }, hostArea.routeGrants, true)
  const fakeHostAreaClient = {
    getShellSession: () => ({
      pageRoutes: hostArea.pageRoutes,
      pageRouteGrants: hostArea.pageRouteGrants,
      grants: { native: hostAreaGranted }
    })
  } as unknown as Parameters<typeof servedHere>[0]
  expect(servedHere(fakeHostAreaClient, '/h/host-1/session/wt-1')).toBe(true)
  expect(servedHere(fakeHostAreaClient, '/h/host-1/files/wt-1')).toBe(true)
  // Ordinary workspace previews remain in-document while chat-attachment previews hand off to their dedicated route session.
  expect(
    servedHere(
      fakeHostAreaClient,
      '/h/host-1/files/preview/wt-1?source=worktree&relativePath=README.md'
    )
  ).toBe(true)
  expect(
    servedHere(fakeHostAreaClient, '/h/host-1/files/preview/wt-1?relativePath=README.md')
  ).toBe(true)
  expect(
    servedHere(
      fakeHostAreaClient,
      `/h/host-1/files/preview/wt-1?source=chatAttachment&absolutePath=${encodeURIComponent(zipAttachment)}`
    )
  ).toBe(false)
  expect(
    readBridgeNativeVerbCall({
      method: 'native.file.share',
      granted: hostAreaGranted,
      params: { action: 'open', worktreeId: 'wt-1', relativePath: 'release notes.zip' }
    })
  ).toMatchObject({ ok: true, verb: 'native.file.share' })
  expect(
    readBridgeNativeVerbCall({
      method: 'native.file.share',
      granted: hostAreaGranted,
      params: { action: 'open', attachmentPath: zipAttachment }
    })
  ).toMatchObject({ ok: false, refusal: 'ungranted' })

  // A standalone Files-only route retains workspace sharing and cannot invoke chat ZIP export.
  const filesOnlyGranted = bridgeSessionGrants(
    { params: undefined },
    grantsForRoute(routes, '/h/host-1/files/wt-1'),
    false
  )
  expect(
    readBridgeNativeVerbCall({
      method: 'native.file.share',
      granted: filesOnlyGranted,
      params: { action: 'open', worktreeId: 'wt-1', relativePath: 'release notes.zip' }
    })
  ).toMatchObject({ ok: true, verb: 'native.file.share' })
  expect(
    readBridgeNativeVerbCall({
      method: 'native.file.share',
      granted: filesOnlyGranted,
      params: { action: 'open', attachmentPath: zipAttachment }
    })
  ).toMatchObject({ ok: false, refusal: 'ungranted' })

  // An older shell grants native.file.share for worktree files without the attachment-share capability.
  expect(
    readBridgeNativeVerbCall({
      method: 'native.file.share',
      granted: ['native.file.share'],
      params: { action: 'open', worktreeId: 'wt-1', relativePath: 'release notes.zip' }
    })
  ).toMatchObject({ ok: true, verb: 'native.file.share' })
  expect(
    readBridgeNativeVerbCall({
      method: 'native.file.share',
      granted: ['native.file.share'],
      params: { action: 'open', attachmentPath: zipAttachment }
    })
  ).toMatchObject({ ok: false, refusal: 'ungranted' })

  // A dedicated preview route grants attachment export only for chatAttachment opens, not worktree previews.
  const previewView = routeViewOf(routes, '/h/host-1/files/preview/wt-1', false)
  const worktreePreviewGranted = bridgeSessionGrants(
    { params: { source: 'worktree', relativePath: 'release notes.zip' } },
    previewView.routeGrants,
    previewView.ownsHostArea
  )
  expect(
    readBridgeNativeVerbCall({
      method: 'native.file.share',
      granted: worktreePreviewGranted,
      params: { action: 'open', worktreeId: 'wt-1', relativePath: 'release notes.zip' }
    })
  ).toMatchObject({ ok: true, verb: 'native.file.share' })
  expect(
    readBridgeNativeVerbCall({
      method: 'native.file.share',
      granted: worktreePreviewGranted,
      params: { action: 'open', attachmentPath: zipAttachment }
    })
  ).toMatchObject({ ok: false, refusal: 'ungranted' })

  const chatAttachmentPreviewGranted = bridgeSessionGrants(
    { params: { source: 'chatAttachment', absolutePath: zipAttachment } },
    previewView.routeGrants,
    previewView.ownsHostArea
  )
  expect(
    readBridgeNativeVerbCall({
      method: 'native.file.share',
      granted: chatAttachmentPreviewGranted,
      params: { action: 'open', attachmentPath: zipAttachment }
    })
  ).toMatchObject({ ok: true, verb: 'native.file.share' })
  for (const badPath of [
    '/profile/agent-session-attachments/12345678-1234-1234-1234-123456789abc/notes.txt',
    '/tmp/release notes.zip'
  ]) {
    expect(
      readBridgeNativeVerbCall({
        method: 'native.file.share',
        granted: chatAttachmentPreviewGranted,
        params: { action: 'open', attachmentPath: badPath }
      })
    ).toMatchObject({ ok: false, refusal: 'invalid-params' })
  }

  // Native server binds attachmentPath to the exact chatAttachment route opened by the shell.
  let activeRoute: { params?: Readonly<Record<string, string>> } | null = {
    params: { source: 'chatAttachment', absolutePath: zipAttachment }
  }
  const serveVerb = vi.fn(async () => ({}))
  const serveNative = createNativeVerbServer({
    granted: chatAttachmentPreviewGranted,
    route: () => activeRoute,
    serveVerb
  })
  await expect(
    serveNative('req-1', 'native.file.share', { action: 'open', attachmentPath: zipAttachment })
  ).resolves.toEqual({ id: 'req-1', ok: true, result: {} })
  expect(serveVerb).toHaveBeenCalledTimes(1)

  const otherZipAttachment =
    '/profile/agent-session-attachments/12345678-1234-1234-1234-123456789abc/other.zip'
  const fakeChatAttachmentClient = {
    getShellSession: () => ({
      pageRoutes: previewView.pageRoutes,
      pageRouteGrants: previewView.pageRouteGrants,
      grants: { native: chatAttachmentPreviewGranted }
    })
  } as unknown as Parameters<typeof servedHere>[0]
  expect(
    servedHere(
      fakeChatAttachmentClient,
      `/h/host-1/files/preview/wt-1?source=chatAttachment&absolutePath=${encodeURIComponent(otherZipAttachment)}`
    )
  ).toBe(false)
  await expect(
    serveNative('req-2', 'native.file.share', {
      action: 'open',
      attachmentPath: otherZipAttachment
    })
  ).rejects.toMatchObject({ code: 'native_verb_ungranted' })

  activeRoute = { params: { source: 'worktree', relativePath: 'release notes.zip' } }
  await expect(
    serveNative('req-3', 'native.file.share', { action: 'open', attachmentPath: zipAttachment })
  ).rejects.toMatchObject({ code: 'native_verb_ungranted' })
  expect(serveVerb).toHaveBeenCalledTimes(1)

  // Paired-host route rejects runtime executionHost overrides.
  activeRoute = { params: { source: 'chatAttachment', absolutePath: zipAttachment } }
  await expect(
    serveNative('req-host-1', 'native.file.share', {
      action: 'open',
      attachmentPath: zipAttachment,
      executionHost: 'runtime:srv-2'
    })
  ).rejects.toMatchObject({ code: 'native_verb_ungranted' })

  // Runtime-scoped route requires the exact matching canonical executionHost and forwards it.
  activeRoute = {
    params: {
      source: 'chatAttachment',
      absolutePath: zipAttachment,
      executionHost: 'runtime:srv-1'
    }
  }
  await expect(
    serveNative('req-host-2', 'native.file.share', {
      action: 'open',
      attachmentPath: zipAttachment
    })
  ).rejects.toMatchObject({ code: 'native_verb_ungranted' })
  await expect(
    serveNative('req-host-3', 'native.file.share', {
      action: 'open',
      attachmentPath: zipAttachment,
      executionHost: 'runtime:srv-2'
    })
  ).rejects.toMatchObject({ code: 'native_verb_ungranted' })
  await expect(
    serveNative('req-host-4', 'native.file.share', {
      action: 'open',
      attachmentPath: zipAttachment,
      executionHost: 'runtime:srv-1'
    })
  ).resolves.toEqual({ id: 'req-host-4', ok: true, result: {} })
  expect(serveVerb).toHaveBeenLastCalledWith('native.file.share', {
    action: 'open',
    attachmentPath: zipAttachment,
    executionHost: 'runtime:srv-1'
  })

  // Unroutable route executionHost fails closed.
  activeRoute = {
    params: {
      source: 'chatAttachment',
      absolutePath: zipAttachment,
      executionHost: 'runtime:unresolved-owner'
    }
  }
  await expect(
    serveNative('req-host-5', 'native.file.share', {
      action: 'open',
      attachmentPath: zipAttachment,
      executionHost: 'runtime:unresolved-owner'
    })
  ).rejects.toMatchObject({ code: 'native_verb_ungranted' })

  // Local and SSH routes omit executionHost on share; runtime overrides are rejected.
  for (const host of ['local', 'ssh:box-1']) {
    activeRoute = {
      params: { source: 'chatAttachment', absolutePath: zipAttachment, executionHost: host }
    }
    await expect(
      serveNative(`req-host-${host}-ok`, 'native.file.share', {
        action: 'open',
        attachmentPath: zipAttachment
      })
    ).resolves.toEqual({ id: `req-host-${host}-ok`, ok: true, result: {} })
    await expect(
      serveNative(`req-host-${host}-bad`, 'native.file.share', {
        action: 'open',
        attachmentPath: zipAttachment,
        executionHost: 'runtime:srv-1'
      })
    ).rejects.toMatchObject({ code: 'native_verb_ungranted' })
  }
})
