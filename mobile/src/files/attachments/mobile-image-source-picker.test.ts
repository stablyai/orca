import type * as DocumentPicker from 'expo-document-picker'
import type * as ImagePicker from 'expo-image-picker'
import { describe, expect, it, vi } from 'vitest'
import type { MobileImageFileFactory } from './mobile-image-source-picker'

vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }))
vi.mock('expo-file-system', () => ({ File: class {} }))
vi.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
  UIImagePickerPreferredAssetRepresentationMode: { Compatible: 'compatible' },
  PermissionStatus: { GRANTED: 'granted' }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

import { PermissionStatus } from 'expo-image-picker'
import { pickMobileImages } from './mobile-image-source-picker'

const grantedPermission: ImagePicker.MediaLibraryPermissionResponse = {
  granted: true,
  status: PermissionStatus.GRANTED,
  expires: 'never',
  canAskAgain: true
}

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
          readBytesSync() {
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
    const requestLibraryPermission = vi.fn<typeof ImagePicker.requestMediaLibraryPermissionsAsync>(
      async () => grantedPermission
    )

    const picked = []
    for await (const image of pickMobileImages('library', {
      requestLibraryPermission,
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

  it('yields nothing when photo-library or file picking is cancelled', async () => {
    const launchLibrary = vi.fn<typeof ImagePicker.launchImageLibraryAsync>(async () => ({
      canceled: true,
      assets: null
    }))
    const launchFiles = vi.fn<typeof DocumentPicker.getDocumentAsync>(async () => ({
      canceled: true,
      assets: null
    }))
    const requestLibraryPermission = vi.fn<typeof ImagePicker.requestMediaLibraryPermissionsAsync>(
      async () => grantedPermission
    )

    const libraryPicked = []
    for await (const image of pickMobileImages('library', {
      requestLibraryPermission,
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
