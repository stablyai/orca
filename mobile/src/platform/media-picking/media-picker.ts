import {
  pickMobileImage,
  pickMobileImages
} from '../../files/attachments/mobile-image-source-picker'
import { pickMobileFiles } from '../../files/attachments/mobile-file-source-picker'
import { takeIncomingShareContent } from '../../share/incoming-share-content'
import type { MediaPicker } from './media-picker-contract'

// Keep Expo picker imports in the native sibling: their codegen lookup throws in browsers.
const devicePicker: MediaPicker = {
  pickImage: (source) => pickMobileImage(source),
  pickImages: (source) => pickMobileImages(source),
  pickFiles: () => pickMobileFiles(),
  takeShare: takeIncomingShareContent
}

export function useMediaPicker(): MediaPicker {
  // Reuse module functions so dependency lists do not restart effects each render.
  return devicePicker
}
