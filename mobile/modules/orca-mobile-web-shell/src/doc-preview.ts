import { requireOptionalNativeModule } from 'expo-modules-core'

export type MobileDocPreviewRequest = {
  requestId: string
  grantId: string
  relativePath: string
  method: 'GET' | 'HEAD'
  range?: string
}

export type MobileDocPreviewEvent = MobileDocPreviewRequest | { requestId: string; cancelled: true }

export type MobileDocPreviewResponse = {
  status: number
  contentType: string
  contentBase64: string
  byteCount: number
  contentRange?: string
}

export function supportsNativeDocPreview(): boolean {
  const shell = requireOptionalNativeModule<{ supportsDocPreview?: () => boolean }>(
    'OrcaMobileWebShell'
  )
  return shell?.supportsDocPreview?.() === true
}
