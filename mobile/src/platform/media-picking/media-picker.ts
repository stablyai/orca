import {
  pickMobileImage,
  pickMobileImages,
  pickRecentPhotoSelection
} from '../../files/attachments/mobile-image-source-picker'
import { pickMobileFiles } from '../../files/attachments/mobile-file-source-picker'
import type { MediaPicker } from './media-picker-contract'
import { nativeRecentPhotoDevice, RECENT_PHOTOS_SUPPORTED } from './native-recent-photos-device'

// Keep Expo picker imports in the native sibling: their codegen lookup throws in browsers.
const devicePicker: MediaPicker = {
  pickImage: (source) => pickMobileImage(source),
  pickImages: (source) => pickMobileImages(source),
  pickFiles: () => pickMobileFiles(),
  recentPhotos: !RECENT_PHOTOS_SUPPORTED
    ? null
    : {
        list: (limit) => nativeRecentPhotoDevice.list(limit),
        // RN's Image draws ph:// ids itself, at the tile's size.
        thumbnailUri: (id) => id,
        manage: async () => {
          await nativeRecentPhotoDevice.manage()
        },
        pick: (ids) => pickRecentPhotoSelection(ids, nativeRecentPhotoDevice)
      },
  pickRecentPhotos: null,
  canTakePhoto: true
}

export function useMediaPicker(): MediaPicker {
  // Reuse module functions so dependency lists do not restart effects each render.
  return devicePicker
}
