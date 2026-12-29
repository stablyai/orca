import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type SharedCall = { uri: string; mime: string }

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const PNG_BASE64 = Buffer.from(PNG_BYTES).toString('base64')
const PNG_DATA_URI = `data:image/png;base64,${PNG_BASE64}`

type PhoneState = {
  platform: { OS: string; Version: number }
  files: Map<string, { bytes: Uint8Array; type: string | null }>
  folders: string[]
  shared: SharedCall[]
  saved: SharedCall[]
  downloadedFileName: string
  downloadedFileType: string | null
  downloadedBytes: Uint8Array
}

type PageState = {
  rejectFileNameParam: boolean
  runCalls: unknown[]
}

const phone = vi.hoisted((): PhoneState => ({
  platform: { OS: 'android', Version: 34 },
  files: new Map<string, { bytes: Uint8Array; type: string | null }>(),
  folders: [],
  shared: [],
  saved: [],
  downloadedFileName: '5da117ec63c94b9df71d317b2748b3d9',
  downloadedFileType: null,
  downloadedBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
}))

const page = vi.hoisted((): PageState => ({
  rejectFileNameParam: false,
  runCalls: []
}))

vi.mock('react-native', () => ({
  Platform: phone.platform
}))

vi.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useNavigation: () => ({ isFocused: () => true })
}))

vi.mock('expo-clipboard', () => ({
  setImageAsync: async () => {}
}))

vi.mock('expo-file-system', () => {
  class Directory {
    constructor(readonly uri: string) {}
    delete(): void {
      for (const key of phone.files.keys()) {
        if (key.startsWith(`${this.uri}/`)) {
          phone.files.delete(key)
        }
      }
    }
  }

  class File {
    uri: string
    constructor(folder: { uri: string }, name: string) {
      this.uri = `${folder.uri}/${name}`
    }
    static async downloadFileAsync(_url: string, folder: Directory): Promise<File> {
      const file = new File(folder, phone.downloadedFileName)
      phone.files.set(file.uri, {
        bytes: phone.downloadedBytes.slice(),
        type: phone.downloadedFileType
      })
      return file
    }
    get name(): string {
      return this.uri.split('/').at(-1) ?? ''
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
      return phone.files.get(this.uri)?.type ?? null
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
    async base64(): Promise<string> {
      return Buffer.from(phone.files.get(this.uri)?.bytes ?? new Uint8Array(0)).toString('base64')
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

  return { File, Directory, FileMode: { ReadOnly: 'r' } }
})

vi.mock('../media-picking/native-media-device', () => ({
  freshCacheFolder: (name: string) => {
    for (const uri of phone.files.keys()) {
      if (uri.startsWith(`${name}/`)) {
        phone.files.delete(uri)
      }
    }
    phone.folders.push(name)
    return {
      uri: `${name}/${phone.folders.length}`,
      delete: () => {
        for (const uri of phone.files.keys()) {
          if (uri.startsWith(`${name}/${phone.folders.length}/`)) {
            phone.files.delete(uri)
          }
        }
      }
    }
  }
}))

vi.mock('../../../modules/orca-mobile-web-shell/src/index', () => ({
  saveImageToPhotos: async (uri: string, mime: string) => {
    phone.saved.push({ uri, mime })
  },
  shareFile: async (uri: string, mime: string) => {
    phone.shared.push({ uri, mime })
  }
}))

vi.mock('../../mobile-web-shell/bridge/native-capabilities/use-native-verbs', async () => {
  const actual = await vi.importActual<
    typeof import('../../mobile-web-shell/bridge/native-capabilities/use-native-verbs')
  >('../../mobile-web-shell/bridge/native-capabilities/use-native-verbs')
  return {
    ...actual,
    useNativeVerbs: () => ({
      canActOnImages: true,
      stageImage: async () => {},
      runImageAction: async (params: Record<string, unknown>) => {
        page.runCalls.push(params)
        if (page.rejectFileNameParam && 'fileName' in params) {
          throw new actual.NativeVerbError(
            'native_verb_params',
            'native.image.act was called with params it does not take'
          )
        }
      }
    })
  }
})

import { readBridgeNativeVerbCall } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import type { ImageActionsFor } from './image-actions-contract'
import { useImageActions } from './image-actions.web'
import { createNativeImageActions } from './native-image-actions'

beforeEach(() => {
  Object.assign(phone.platform, { OS: 'android', Version: 34 })
  phone.files.clear()
  phone.folders.length = 0
  phone.shared.length = 0
  phone.saved.length = 0
  phone.downloadedFileName = '5da117ec63c94b9df71d317b2748b3d9'
  phone.downloadedFileType = null
  phone.downloadedBytes = PNG_BYTES.slice()
  page.rejectFileNameParam = false
  page.runCalls.length = 0
})

describe('native.image.act filename & MIME preservation', () => {
  it('preserves original PNG filename and image/png MIME when sharing a staged bot item attachment', async () => {
    const actions = createNativeImageActions(() => true)
    await actions.serve({ action: 'stage', offset: 0, base64: PNG_BASE64 })
    await actions.serve({
      action: 'run',
      operation: 'share',
      fileName: 'example.png',
      source: { kind: 'staged', mime: 'image/png', byteLength: PNG_BYTES.byteLength }
    })

    expect(phone.shared).toEqual([
      {
        uri: expect.stringMatching(
          /^content:\/\/com\.orca\.test\.FileSystemFileProvider\/cached_expo_files\/orca-image-actions\/\d+\/example\.png$/
        ),
        mime: 'image/png'
      }
    ])
  })

  it('appends .png when staged share fileName has no extension and sanitizes unsafe paths', async () => {
    const actions = createNativeImageActions(() => true)

    await actions.serve({ action: 'stage', offset: 0, base64: PNG_BASE64 })
    await actions.serve({
      action: 'run',
      operation: 'share',
      fileName: 'screenshot',
      source: { kind: 'staged', mime: 'image/png', byteLength: PNG_BYTES.byteLength }
    })
    expect(phone.shared.at(-1)).toEqual({
      uri: expect.stringMatching(/\/screenshot\.png$/),
      mime: 'image/png'
    })

    await actions.serve({ action: 'stage', offset: 0, base64: PNG_BASE64 })
    await actions.serve({
      action: 'run',
      operation: 'share',
      fileName: '../../etc/passwd.png',
      source: { kind: 'staged', mime: 'image/png', byteLength: PNG_BYTES.byteLength }
    })
    expect(phone.shared.at(-1)).toEqual({
      uri: expect.stringMatching(/\/orca-image-actions\/\d+\/passwd\.png$/),
      mime: 'image/png'
    })

    await actions.serve({ action: 'stage', offset: 0, base64: PNG_BASE64 })
    await actions.serve({
      action: 'run',
      operation: 'share',
      source: { kind: 'staged', mime: 'image/png', byteLength: PNG_BYTES.byteLength }
    })
    expect(phone.shared.at(-1)).toEqual({
      uri: expect.stringMatching(/\/orca-image-actions\/\d+\/image\.png$/),
      mime: 'image/png'
    })
  })

  it('sniffs PNG magic bytes and adds .png when downloading an extensionless hash URL image', async () => {
    const actions = createNativeImageActions(() => true)
    await actions.serve({
      action: 'run',
      operation: 'share',
      source: { kind: 'url', url: 'https://cdn.example.com/5da117ec63c94b9df71d317b2748b3d9' }
    })

    expect(phone.shared).toEqual([
      {
        uri: expect.stringMatching(/\/5da117ec63c94b9df71d317b2748b3d9\.png$/),
        mime: 'image/png'
      }
    ])
  })

  it('validates optional fileName in bridge verb schema and rejects unknown extra keys', () => {
    expect(
      readBridgeNativeVerbCall({
        method: 'native.image.act',
        granted: ['native.image.act'],
        params: {
          action: 'run',
          operation: 'share',
          fileName: 'example.png',
          source: { kind: 'staged', mime: 'image/png', byteLength: 12 }
        }
      })
    ).toMatchObject({ ok: true })

    expect(
      readBridgeNativeVerbCall({
        method: 'native.image.act',
        granted: ['native.image.act'],
        params: {
          action: 'run',
          operation: 'share',
          unexpected: true,
          source: { kind: 'staged', mime: 'image/png', byteLength: 12 }
        }
      })
    ).toMatchObject({ refusal: 'invalid-params' })
  })

  it('passes sanitized fileName from useImageActions and retries without fileName on older strict shells', async () => {
    const captured: (ImageActionsFor | null)[] = []
    const Probe = () => {
      captured.push(useImageActions())
      return null
    }
    let renderer: ReactTestRenderer | undefined
    try {
      act(() => {
        renderer = create(createElement(Probe))
      })
      const actionsFor = captured.at(-1) ?? null
      expect(actionsFor).not.toBeNull()
      const actNew = actionsFor?.(PNG_DATA_URI, '../../etc/example.png')
      expect(actNew).not.toBeNull()
      await actNew?.('share')
      expect(page.runCalls).toEqual([
        {
          operation: 'share',
          fileName: 'example.png',
          source: { kind: 'staged', mime: 'image/png', byteLength: PNG_BYTES.byteLength }
        }
      ])

      page.runCalls.length = 0
      page.rejectFileNameParam = true
      const actOldShell = actionsFor?.(PNG_DATA_URI, 'example.png')
      await actOldShell?.('share')
      expect(page.runCalls).toEqual([
        {
          operation: 'share',
          fileName: 'example.png',
          source: { kind: 'staged', mime: 'image/png', byteLength: PNG_BYTES.byteLength }
        },
        {
          operation: 'share',
          source: { kind: 'staged', mime: 'image/png', byteLength: PNG_BYTES.byteLength }
        }
      ])
    } finally {
      act(() => renderer?.unmount())
    }
  })
})
