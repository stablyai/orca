import { beforeEach, describe, expect, it, vi } from 'vitest'

type FileOverride = {
  type?: string | null
  name?: string | null
  uri?: string
}

type ShareState = {
  files: Set<string>
  folders: string[]
  shared: { uri: string; mime: string }[]
  fileOverride: FileOverride | null
}

const shareState = vi.hoisted((): ShareState => ({
  files: new Set(),
  folders: [],
  shared: [],
  fileOverride: null
}))

vi.mock('react-native', () => ({
  Platform: { OS: 'android', Version: 34 },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

vi.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useNavigation: () => ({ isFocused: () => true })
}))

vi.mock('expo-image-picker', () => ({
  PermissionStatus: { DENIED: 'denied' },
  getMediaLibraryPermissionsAsync: async () => ({ status: 'granted' })
}))

vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: null })
}))

vi.mock('expo-file-system', () => {
  class MockFile {
    readonly uri: string
    readonly name: string | null
    readonly type: string | null
    constructor(folder: { uri: string }, name: string) {
      const override = shareState.fileOverride
      shareState.fileOverride = null
      this.name = override && 'name' in override ? (override.name ?? null) : name
      this.uri = override?.uri ?? `${folder.uri}/${name}`
      this.type = override && 'type' in override ? (override.type ?? null) : ''
    }
    get contentUri() {
      return this.uri
    }
    get exists() {
      return shareState.files.has(this.uri)
    }
    create() {
      shareState.files.add(this.uri)
    }
    open() {
      return { writeBytes: async () => {}, close: () => {} }
    }
    delete() {
      shareState.files.delete(this.uri)
    }
    async copy(destination: MockFile) {
      shareState.files.add(destination.uri)
    }
  }
  return { File: MockFile, Directory: class {}, Paths: { cache: { uri: 'file:///cache' } } }
})

vi.mock('../media-picking/native-media-device', () => ({
  freshCacheFolder: (name: string) => {
    shareState.folders.push(name)
    return { uri: `file:///cache/${name}/${shareState.folders.length}` }
  },
  discardUnreturnedMediaFile: (file: { delete: () => void }) => file.delete()
}))

vi.mock('../../../modules/orca-mobile-web-shell/src/index', () => ({
  saveImageToPhotos: async () => {},
  shareFile: async (uri: string, mime: string) => {
    shareState.shared.push({ uri, mime })
  }
}))

import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { createNativeFileSharer } from './native-file-share'

// Fresh client per call avoids native-host-file-handoff cache reuse across test cases.
function createFreshClient(): RpcClient {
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

async function share(relativePath: string, override?: FileOverride): Promise<string | undefined> {
  shareState.fileOverride = override ?? null
  const client = createFreshClient()
  const sharer = createNativeFileSharer(
    () => client,
    () => true
  )
  await sharer.serve({ action: 'open', worktreeId: 'wt-1', relativePath })
  return shareState.shared.at(-1)?.mime
}

beforeEach(() => {
  shareState.files.clear()
  shareState.folders.length = 0
  shareState.shared.length = 0
  shareState.fileOverride = null
})

describe('createNativeFileSharer MIME type fallback', () => {
  it.each([
    ['my report 2026.pdf', '', 'application/pdf'],
    ['vacation photo.PNG', null, 'image/png'],
    ['notes draft.md', '   ', 'text/markdown']
  ] as const)(
    'infers MIME type from filename with spaces (%s) when file.type is %j',
    async (relativePath, type, expected) => {
      expect(await share(relativePath, { type })).toBe(expected)
    }
  )

  it.each([
    ['截图 1.png', '', 'image/png'],
    [
      '年度 报告.docx',
      null,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ],
    ['会议 记录.mp4', '', 'video/mp4']
  ] as const)(
    'infers MIME type from CJK filename with spaces (%s) when file.type is %j',
    async (relativePath, type, expected) => {
      expect(await share(relativePath, { type })).toBe(expected)
    }
  )

  it.each([
    {
      label: 'percent-encoded CJK URI',
      relativePath: 'fallback.bin',
      override: { name: '', uri: 'file:///cache/%E6%88%AA%E5%9B%BE%201.jpg', type: '' },
      expected: 'image/jpeg'
    },
    {
      label: 'percent-encoded URI with query and fragment',
      relativePath: 'fallback.bin',
      override: {
        name: '',
        uri: 'file:///cache/%E6%8A%A5%E5%91%8A%202026.pdf?download=1#page=2',
        type: ''
      },
      expected: 'application/pdf'
    },
    {
      label: 'malformed percent sequence in filename',
      relativePath: '100% 报告.pdf',
      override: { type: '' },
      expected: 'application/pdf'
    },
    {
      label: 'malformed percent sequence in URI fallback',
      relativePath: 'fallback.bin',
      override: { name: '', uri: 'file:///cache/100% 报告.pdf', type: '' },
      expected: 'application/pdf'
    }
  ])(
    'falls back cleanly for $label without throwing',
    async ({ relativePath, override, expected }) => {
      expect(await share(relativePath, override)).toBe(expected)
    }
  )

  it('keeps explicit file.type when present instead of overriding with the extension', async () => {
    expect(await share('photo.png', { type: 'image/webp' })).toBe('image/webp')
  })

  it.each(['.env', '.gitignore', 'README', 'archive.', 'data.unknownext', 'foo.toString'])(
    'falls back to application/octet-stream for %s when file.type is empty',
    async (relativePath) => {
      expect(await share(relativePath, { type: '' })).toBe('application/octet-stream')
    }
  )
})
