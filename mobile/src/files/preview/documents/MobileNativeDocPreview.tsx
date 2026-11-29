import type { NativeDocPreviewProps } from './native-doc-preview-props'

export function MobileNativeDocPreview({ fallback }: NativeDocPreviewProps) {
  return fallback()
}
