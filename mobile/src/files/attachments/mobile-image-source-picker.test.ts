import type * as DocumentPicker from 'expo-document-picker'
import type * as ImagePicker from 'expo-image-picker'
import { describe, expect, it, vi } from 'vitest'
import type { MobileImageFileFactory } from './mobile-image-source-picker'

vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }))
vi.mock('expo-file-system', () => ({ File: class {}, FileMode: { ReadOnly: 'r' } }))
vi.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
  UIImagePickerPreferredAssetRepresentationMode: { Compatible: 'compatible' },
  PermissionStatus: { GRANTED: 'granted' }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

import {
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES,
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR
} from '../../../../src/shared/clipboard/clipboard-image'
import { pickMobileImages, pickRecentPhotoSelection } from './mobile-image-source-picker'

function createFakeFileFactory(
  payloads: Readonly<Record<string, Uint8Array>>
): MobileImageFileFactory {
  return (uri) => {
    const bytes = payloads[uri]
    if (!bytes) {
      throw new Error(`missing fixture for ${uri}`)
    }
    return {
      size: bytes.byteLength,
      open() {
        let read = false
        return {
          size: bytes.byteLength,
          async readBytes() {
            if (read) {
              return new Uint8Array(0)
            }
            read = true
            return bytes
          },
          close() {}
        }
      }
    }
  }
}

describe('pickMobileImages', () => {
  it('requests ordered multi-selection capped at ten photos and bounds yielded assets to ten in pick order', async () => {
    const payloads: Record<string, Uint8Array> = {}
    const assets: ImagePicker.ImagePickerAsset[] = Array.from({ length: 12 }, (_, index) => {
      const uri = `file:///photo-${index + 1}.jpg`
      payloads[uri] = new Uint8Array([index + 1])
      return { uri, width: 100, height: 100, fileSize: 1 }
    })
    const launchLibrary = vi.fn<typeof ImagePicker.launchImageLibraryAsync>(async () => ({
      canceled: false,
      assets
    }))
    const picked = []
    for await (const image of pickMobileImages('library', {
      launchLibrary,
      createFile: createFakeFileFactory(payloads)
    })) {
      picked.push(image)
    }

    expect(launchLibrary).toHaveBeenCalledWith(
      expect.objectContaining({
        allowsMultipleSelection: true,
        selectionLimit: 10,
        orderedSelection: true
      })
    )
    expect(picked.map((image) => image.uri)).toEqual(assets.slice(0, 10).map((asset) => asset.uri))
  })

  it('bounds multi-file picks to ten items and yields later valid items past an oversized pick before failing', async () => {
    const payloads: Record<string, Uint8Array> = {}
    const assets: DocumentPicker.DocumentPickerAsset[] = Array.from({ length: 12 }, (_, index) => {
      const uri = `file:///doc-${index + 1}.png`
      payloads[uri] = new Uint8Array([index + 1])
      return {
        uri,
        name: `doc-${index + 1}.png`,
        mimeType: 'image/png',
        size: index === 1 ? CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1 : 1,
        lastModified: 0
      }
    })
    const launchFiles = vi.fn<typeof DocumentPicker.getDocumentAsync>(async () => ({
      canceled: false,
      assets
    }))

    const picked = []
    let thrown: unknown = null
    try {
      for await (const image of pickMobileImages('files', {
        launchFiles,
        createFile: createFakeFileFactory(payloads)
      })) {
        picked.push(image)
      }
    } catch (error) {
      thrown = error
    }

    expect(picked.map((image) => image.uri)).toEqual(
      assets
        .slice(0, 10)
        .filter((_asset, index) => index !== 1)
        .map((asset) => asset.uri)
    )
    expect(thrown).toBeInstanceOf(Error)
    if (thrown instanceof Error) {
      expect(thrown.message).toBe(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
    }
  })

  it('yields nothing when photo-library or file picking is cancelled', async () => {
    const launchLibrary = vi.fn<typeof ImagePicker.launchImageLibraryAsync>(async () => ({
      canceled: true,
      assets: null
    }))
    const launchFiles = vi.fn<typeof DocumentPicker.getDocumentAsync>(async () => ({
      canceled: true,
      assets: null
    }))
    const libraryPicked = []
    for await (const image of pickMobileImages('library', {
      launchLibrary
    })) {
      libraryPicked.push(image)
    }

    const filesPicked = []
    for await (const image of pickMobileImages('files', {
      launchFiles
    })) {
      filesPicked.push(image)
    }

    expect(libraryPicked).toEqual([])
    expect(filesPicked).toEqual([])
  })
})

describe('pickRecentPhotoSelection', () => {
  it('discards only the rendered copies the draft did not keep, including one the upload refused', async () => {
    const payloads: Record<string, Uint8Array> = {
      'file:///a.jpg': new Uint8Array([1]),
      'file:///b.jpg': new Uint8Array([2]),
      'file:///c.jpg': new Uint8Array([3])
    }
    const discard = vi.fn()
    const selection = pickRecentPhotoSelection(
      ['a', 'b', 'c'],
      {
        render: async (id) => ({ uri: `file:///${id}.jpg`, width: 1, height: 1 }),
        discard
      },
      createFakeFileFactory(payloads)
    )
    const seen: string[] = []
    await expect(
      (async () => {
        for await (const photo of selection.recentPhotos) {
          seen.push(photo.uri!)
          if (seen.length === 2) {
            throw new Error('no slot left')
          }
        }
      })()
    ).rejects.toThrow('no slot left')
    selection.release(['file:///a.jpg'])

    expect(seen).toEqual(['file:///a.jpg', 'file:///b.jpg'])
    expect(discard.mock.calls).toEqual([['file:///b.jpg']])
  })
})
