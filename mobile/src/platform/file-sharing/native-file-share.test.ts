// Regression test for #91594: prevents Android native file sharing from falling back to
// application/octet-stream when filenames contain spaces or non-ASCII characters (causing
// expo-file-system's file.type / MimeTypeMap.getFileExtensionFromUrl to return empty).
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Phone = {
  platform: { OS: string; Version: number | string }
  files: Set<string>
  folders: string[]
  shared: [uri: string, mime: string][]
  mimeByName: Record<string, string>
}

const phone = vi.hoisted((): Phone => ({
  platform: { OS: 'android', Version: 34 },
  files: new Set(),
  folders: [],
  shared: [],
  mimeByName: {}
}))

vi.mock('react-native', () => ({
  Platform: phone.platform,
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

vi.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useNavigation: () => ({ isFocused: () => true })
}))

vi.mock('expo-image-picker', () => ({
  getMediaLibraryPermissionsAsync: async () => ({ status: 'granted' }),
  PermissionStatus: { GRANTED: 'granted' }
}))

vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: null })
}))

vi.mock('expo-file-system', () => {
  class File {
    readonly uri: string
    constructor(
      folder: { uri: string },
      readonly name: string
    ) {
      this.uri = `${folder.uri}/${name}`
    }
    get contentUri() {
      return this.uri
    }
    get type() {
      return phone.mimeByName[this.name] ?? ''
    }
    get exists() {
      return phone.files.has(this.uri)
    }
    create() {
      phone.files.add(this.uri)
    }
    open() {
      return { writeBytes: async () => {}, close: () => {} }
    }
    delete() {
      phone.files.delete(this.uri)
    }
    async copy(destination: File) {
      phone.files.add(destination.uri)
    }
  }
  return { File, Directory: class {}, Paths: { cache: { uri: 'cache:' } } }
})

vi.mock('../media-picking/native-media-device', () => ({
  freshCacheFolder: (name: string) => {
    for (const uri of phone.files) {
      if (uri.startsWith(`${name}/`)) {
        phone.files.delete(uri)
      }
    }
    phone.folders.push(name)
    return { uri: `${name}/${phone.folders.length}` }
  },
  discardUnreturnedMediaFile: (file: { delete: () => void }) => file.delete()
}))

vi.mock('../../../modules/orca-mobile-web-shell/src/index', () => ({
  saveImageToPhotos: async () => {},
  shareFile: async (uri: string, mime: string) => {
    phone.shared.push([uri, mime])
  }
}))

import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { createNativeFileSharer } from './native-file-share'

function createMockClient(): RpcClient {
  return {
    sendRequest: async (method) =>
      method === 'files.stat'
        ? { id: 's', ok: true, result: { size: 3, isDirectory: false, mtime: 1, ctime: 1 } }
        : { id: 'c', ok: true, result: { contentBase64: 'AAAA', bytesRead: 3, eof: true } },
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

describe('native file share MIME resolution (#91594)', () => {
  beforeEach(() => {
    phone.files.clear()
    phone.folders = []
    phone.shared = []
    phone.mimeByName = {}
  })

  it('derives MIME from extension when Android file.type is empty for spaced or non-ASCII filenames', async () => {
    const client = createMockClient()
    const sharer = createNativeFileSharer(
      () => client,
      () => true
    )

    await sharer.serve({ action: 'open', worktreeId: 'wt-1', relativePath: 'docs/报告 1.pdf' })
    await sharer.serve({ action: 'open', worktreeId: 'wt-1', relativePath: 'images/截图 2026.png' })
    await sharer.serve({ action: 'open', worktreeId: 'wt-1', relativePath: 'notes/会议纪要.docx' })
    await sharer.serve({ action: 'open', worktreeId: 'wt-1', relativePath: 'notes/说明 1.TXT' })

    expect(phone.shared).toEqual([
      ['orca-file-share/1/报告 1.pdf', 'application/pdf'],
      ['orca-file-share/2/截图 2026.png', 'image/png'],
      [
        'orca-file-share/3/会议纪要.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      ],
      ['orca-file-share/4/说明 1.TXT', 'text/plain']
    ])
  })

  it('prefers non-empty file.type when present and falls back to application/octet-stream for unknown or extensionless names', async () => {
    phone.mimeByName['custom.bin'] = 'application/x-custom'
    const client = createMockClient()
    const sharer = createNativeFileSharer(
      () => client,
      () => true
    )

    await sharer.serve({ action: 'open', worktreeId: 'wt-1', relativePath: 'custom.bin' })
    await sharer.serve({ action: 'open', worktreeId: 'wt-1', relativePath: 'README' })
    await sharer.serve({ action: 'open', worktreeId: 'wt-1', relativePath: '.env' })
    await sharer.serve({ action: 'open', worktreeId: 'wt-1', relativePath: '归档 2026.zip' })
    await sharer.serve({ action: 'open', worktreeId: 'wt-1', relativePath: 'data.unknownext' })

    expect(phone.shared).toEqual([
      ['orca-file-share/1/custom.bin', 'application/x-custom'],
      ['orca-file-share/2/README', 'application/octet-stream'],
      ['orca-file-share/3/.env', 'application/octet-stream'],
      ['orca-file-share/4/归档 2026.zip', 'application/zip'],
      ['orca-file-share/5/data.unknownext', 'application/octet-stream']
    ])
  })
})
