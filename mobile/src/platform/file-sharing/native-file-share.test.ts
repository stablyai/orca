import { beforeEach, describe, expect, it, vi } from 'vitest'

type SharedCall = { uri: string; mime: string }

type FakeFileState = {
  bytes: Uint8Array
  type: string | null
}

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])
const GIF_HEADER = new TextEncoder().encode('GIF89a\x01\x00\x01\x00\x00\x00')
const WEBP_HEADER = new TextEncoder().encode('RIFF\x24\x00\x00\x00WEBP')
const PDF_HEADER = new TextEncoder().encode('%PDF-1.7\n')

type PhoneState = {
  platform: { OS: string; Version: number }
  files: Map<string, FakeFileState>
  folders: string[]
  shared: SharedCall[]
  nextChunkBase64: string
  simulateAndroidFileType: (uri: string) => string | null
}

const phone = vi.hoisted((): PhoneState => ({
  platform: { OS: 'android', Version: 34 },
  files: new Map<string, FakeFileState>(),
  folders: [],
  shared: [],
  nextChunkBase64: Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13
  ]).toString('base64'),
  // Mirrors Android MimeTypeMap.getFileExtensionFromUrl returning null for spaces, CJK, or extensionless names.
  simulateAndroidFileType: (uri: string): string | null => {
    const segment = uri.split('/').at(-1) ?? ''
    if (!/^[a-zA-Z0-9._-]+$/.test(segment)) {
      return null
    }
    const dot = segment.lastIndexOf('.')
    if (dot <= 0) {
      return null
    }
    const ext = segment.slice(dot + 1).toLowerCase()
    const map: Record<string, string> = {
      png: 'image/png',
      jpg: 'image/jpeg',
      pdf: 'application/pdf',
      txt: 'text/plain'
    }
    return map[ext] ?? null
  }
}))

vi.mock('react-native', () => ({
  Platform: phone.platform,
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

vi.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useNavigation: () => ({ isFocused: () => true })
}))

vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: null })
}))

vi.mock('expo-image-picker', () => ({
  PermissionStatus: { DENIED: 'denied' },
  getMediaLibraryPermissionsAsync: async () => ({ status: 'granted' })
}))

vi.mock('expo-file-system', () => {
  class Directory {
    constructor(readonly uri: string) {}
  }

  class File {
    uri: string
    constructor(folder: { uri: string }, name: string) {
      this.uri = `${folder.uri}/${name}`
    }
    get name(): string {
      return this.uri.split('/').at(-1) ?? ''
    }
    get parentDirectory(): Directory {
      const slash = this.uri.lastIndexOf('/')
      return new Directory(slash > 0 ? this.uri.slice(0, slash) : this.uri)
    }
    get contentUri(): string {
      return `content://com.orca.test.FileSystemFileProvider/cached_expo_files/${this.uri}`
    }
    get exists(): boolean {
      return phone.files.has(this.uri)
    }
    get size(): number {
      return phone.files.get(this.uri)?.bytes.byteLength ?? 0
    }
    get type(): string | null {
      return phone.files.get(this.uri)?.type ?? phone.simulateAndroidFileType(this.uri)
    }
    create(): void {
      phone.files.set(this.uri, { bytes: new Uint8Array(0), type: null })
    }
    open() {
      const targetUri = this.uri
      return {
        writeBytes: async (chunk: Uint8Array) => {
          const prev = phone.files.get(targetUri)?.bytes ?? new Uint8Array(0)
          const merged = new Uint8Array(prev.byteLength + chunk.byteLength)
          merged.set(prev, 0)
          merged.set(chunk, prev.byteLength)
          phone.files.set(targetUri, { bytes: merged, type: null })
        },
        readBytes: async (length: number) => {
          const current = phone.files.get(targetUri)?.bytes ?? new Uint8Array(0)
          return current.slice(0, length)
        },
        close: () => {}
      }
    }
    delete(): void {
      phone.files.delete(this.uri)
    }
    async copy(destination: File): Promise<void> {
      const state = phone.files.get(this.uri)
      if (!state) {
        throw new Error('source missing')
      }
      phone.files.set(destination.uri, { bytes: state.bytes.slice(), type: state.type })
    }
    async move(destination: File): Promise<void> {
      const state = phone.files.get(this.uri)
      if (!state) {
        throw new Error('source missing')
      }
      phone.files.delete(this.uri)
      phone.files.set(destination.uri, state)
      this.uri = destination.uri
    }
  }

  return {
    File,
    Directory,
    FileMode: { ReadOnly: 'r' },
    Paths: { cache: new Directory('cache') }
  }
})

vi.mock('../media-picking/native-media-device', () => ({
  freshCacheFolder: (name: string) => {
    for (const uri of phone.files.keys()) {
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
    phone.shared.push({ uri, mime })
  }
}))

import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  resolveShareAttachment,
  resolveShareFileName,
  resolveShareMimeType,
  sanitizeShareFileName
} from './mobile-share-file-metadata'
import { createNativeFileSharer } from './native-file-share'

const client: RpcClient = {
  sendRequest: async (method) =>
    method === 'files.stat'
      ? {
          id: 's',
          ok: true,
          result: {
            size: Buffer.from(phone.nextChunkBase64, 'base64').byteLength,
            isDirectory: false,
            mtime: 1,
            ctime: 1
          }
        }
      : {
          id: 'c',
          ok: true,
          result: {
            contentBase64: phone.nextChunkBase64,
            bytesRead: Buffer.from(phone.nextChunkBase64, 'base64').byteLength,
            eof: true
          }
        },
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

beforeEach(() => {
  Object.assign(phone.platform, { OS: 'android', Version: 34 })
  phone.files.clear()
  phone.folders.length = 0
  phone.shared.length = 0
  phone.nextChunkBase64 = Buffer.from(PNG_HEADER).toString('base64')
})

describe('mobile share filename & MIME metadata', () => {
  it('preserves original PNG filename and image/png MIME when cache file is an extensionless hex hash', () => {
    expect(
      resolveShareAttachment({
        originalName: 'example.png',
        cachedName: '5da117ec63c94b9df71d317b2748b3d9',
        knownMimeType: 'image/png'
      })
    ).toEqual({
      fileName: 'example.png',
      mimeType: 'image/png'
    })
  })

  it('appends extension when original filename lacks one without double-appending existing extensions', () => {
    expect(
      resolveShareAttachment({
        originalName: 'screenshot',
        knownMimeType: 'image/png'
      })
    ).toEqual({ fileName: 'screenshot.png', mimeType: 'image/png' })

    expect(
      resolveShareAttachment({
        originalName: 'example.png',
        knownMimeType: 'image/png'
      })
    ).toEqual({ fileName: 'example.png', mimeType: 'image/png' })

    expect(
      resolveShareAttachment({
        originalName: 'PHOTO.PNG',
        knownMimeType: 'image/png'
      })
    ).toEqual({ fileName: 'PHOTO.PNG', mimeType: 'image/png' })

    expect(
      resolveShareAttachment({
        originalName: 'photo.jpeg',
        knownMimeType: 'image/jpeg'
      })
    ).toEqual({ fileName: 'photo.jpeg', mimeType: 'image/jpeg' })
  })

  it('falls back cleanly when no original filename exists for an extensionless hash', () => {
    expect(
      resolveShareAttachment({
        cachedName: '5da117ec63c94b9df71d317b2748b3d9',
        knownMimeType: 'image/png'
      })
    ).toEqual({
      fileName: '5da117ec63c94b9df71d317b2748b3d9.png',
      mimeType: 'image/png'
    })

    expect(
      resolveShareAttachment({
        cachedName: 'image.bin',
        knownMimeType: 'image/png',
        fallbackStem: 'image'
      })
    ).toEqual({
      fileName: 'image.png',
      mimeType: 'image/png'
    })
  })

  it('sanitizes path traversal, reserved chars, dot-only, control chars, and overly long names while keeping .png', () => {
    expect(
      resolveShareFileName({ originalName: '../../etc/passwd.png', mimeType: 'image/png' })
    ).toBe('passwd.png')

    const nested = resolveShareFileName({
      originalName: 'dir/sub\\img:1?.png',
      mimeType: 'image/png'
    })
    expect(nested.endsWith('.png')).toBe(true)
    expect(nested).not.toMatch(/[/\\:?<>|"*]/)
    expect(nested).not.toContain('..')

    expect(sanitizeShareFileName('.')).toBeNull()
    expect(sanitizeShareFileName('..')).toBeNull()
    expect(sanitizeShareFileName('   ')).toBeNull()
    expect(
      resolveShareFileName({ originalName: '..', mimeType: 'image/png', fallbackStem: 'image' })
    ).toBe('image.png')

    const controlName = resolveShareFileName({
      originalName: 'bad\u0000name\nchart.png',
      mimeType: 'image/png'
    })
    expect(controlName.endsWith('.png')).toBe(true)
    expect(
      Array.from(controlName).every((char) => {
        const code = char.charCodeAt(0)
        return code >= 0x20 && code !== 0x7f
      })
    ).toBe(true)

    const longName = resolveShareFileName({
      originalName: `${'a'.repeat(220)}.png`,
      mimeType: 'image/png'
    })
    expect(longName.length).toBeLessThanOrEqual(120)
    expect(longName.endsWith('.png')).toBe(true)
  })

  it('resolves MIME types and extensions across common media, document, text, and unknown fallbacks', () => {
    expect(resolveShareAttachment({ originalName: 'pic', knownMimeType: 'image/jpeg' })).toEqual({
      fileName: 'pic.jpg',
      mimeType: 'image/jpeg'
    })
    expect(resolveShareAttachment({ originalName: 'pic', knownMimeType: 'image/webp' })).toEqual({
      fileName: 'pic.webp',
      mimeType: 'image/webp'
    })
    expect(resolveShareAttachment({ originalName: 'anim', knownMimeType: 'image/gif' })).toEqual({
      fileName: 'anim.gif',
      mimeType: 'image/gif'
    })
    expect(
      resolveShareAttachment({ originalName: 'doc', knownMimeType: 'application/pdf' })
    ).toEqual({
      fileName: 'doc.pdf',
      mimeType: 'application/pdf'
    })
    expect(resolveShareAttachment({ originalName: 'notes', knownMimeType: 'text/plain' })).toEqual({
      fileName: 'notes.txt',
      mimeType: 'text/plain'
    })
    expect(
      resolveShareAttachment({
        originalName: 'blob',
        knownMimeType: 'application/octet-stream'
      })
    ).toEqual({
      fileName: 'blob',
      mimeType: 'application/octet-stream'
    })
  })

  it('sniffs magic bytes for extensionless cached files when known MIME is missing', () => {
    expect(
      resolveShareMimeType({
        fileName: '5da117ec63c94b9df71d317b2748b3d9',
        knownMimeType: null,
        headerBytes: PNG_HEADER
      })
    ).toBe('image/png')
    expect(
      resolveShareMimeType({
        fileName: '5da117ec63c94b9df71d317b2748b3d9',
        knownMimeType: '',
        headerBytes: JPEG_HEADER
      })
    ).toBe('image/jpeg')
    expect(
      resolveShareMimeType({
        fileName: '5da117ec63c94b9df71d317b2748b3d9',
        knownMimeType: 'application/octet-stream',
        headerBytes: GIF_HEADER
      })
    ).toBe('image/gif')
    expect(
      resolveShareMimeType({
        fileName: '5da117ec63c94b9df71d317b2748b3d9',
        knownMimeType: null,
        headerBytes: WEBP_HEADER
      })
    ).toBe('image/webp')
    expect(
      resolveShareMimeType({
        fileName: '5da117ec63c94b9df71d317b2748b3d9',
        knownMimeType: null,
        headerBytes: PDF_HEADER
      })
    ).toBe('application/pdf')
  })
})

describe('createNativeFileSharer orchestration', () => {
  it('derives accurate image/png and application/pdf MIME when Android file.type returns null for spaces or CJK', async () => {
    const sharer = createNativeFileSharer(
      () => client,
      () => true
    )

    await sharer.serve({
      action: 'open',
      worktreeId: 'wt-1',
      relativePath: 'exports/my screenshot.png'
    })
    expect(phone.shared.at(-1)).toEqual({
      uri: expect.stringMatching(/\/my screenshot\.png$/),
      mime: 'image/png'
    })

    await sharer.serve({
      action: 'open',
      worktreeId: 'wt-1',
      relativePath: 'exports/截图.png'
    })
    expect(phone.shared.at(-1)).toEqual({
      uri: expect.stringMatching(/\/截图\.png$/),
      mime: 'image/png'
    })

    phone.nextChunkBase64 = Buffer.from(PDF_HEADER).toString('base64')
    await sharer.serve({
      action: 'open',
      worktreeId: 'wt-1',
      relativePath: 'docs/report (1).pdf'
    })
    expect(phone.shared.at(-1)).toEqual({
      uri: expect.stringMatching(/\/report \(1\)\.pdf$/),
      mime: 'application/pdf'
    })
  })

  it('renames an extensionless hex-hash PNG file in cache and shares it with .png and image/png', async () => {
    const sharer = createNativeFileSharer(
      () => client,
      () => true
    )

    await sharer.serve({
      action: 'open',
      worktreeId: 'wt-1',
      relativePath: 'cache/5da117ec63c94b9df71d317b2748b3d9'
    })

    expect(phone.shared).toEqual([
      {
        uri: expect.stringMatching(/\/5da117ec63c94b9df71d317b2748b3d9\.png$/),
        mime: 'image/png'
      }
    ])
    // Second share of the same file must still hand a .png URI rather than a stale pre-rename cache URI.
    await sharer.serve({
      action: 'open',
      worktreeId: 'wt-1',
      relativePath: 'cache/5da117ec63c94b9df71d317b2748b3d9'
    })
    expect(phone.shared).toHaveLength(2)
    expect(phone.shared[1]).toEqual({
      uri: expect.stringMatching(/\/5da117ec63c94b9df71d317b2748b3d9\.png$/),
      mime: 'image/png'
    })
  })
})
