import type { ReactNode } from 'react'
import type {
  MobileDocPreviewBridge,
  MobileDocPreviewSource
} from '../../../mobile-web-shell/bridge/native-capabilities/bridge-doc-preview-verb'

export type NativeDocPreviewProps = {
  bridge: MobileDocPreviewBridge
  source: MobileDocPreviewSource
  sourceRevision?: string
  fallback: () => ReactNode
}
