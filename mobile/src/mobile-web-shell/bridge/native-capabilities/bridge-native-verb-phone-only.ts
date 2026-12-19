import * as docPreview from './bridge-doc-preview-verb'
import { BRIDGE_NATIVE_VERBS, readBridgeNativeVerb } from './bridge-native-verbs'

// Unknown native methods count as desktop-bound so they wait like any request until refused.
export function isPhoneOnlyNativeVerb(method: string, params?: unknown): boolean {
  if (method === docPreview.BRIDGE_DOC_PREVIEW_VERB) {
    return docPreview.isDocPreviewClose(params)
  }
  const verb = readBridgeNativeVerb(method)
  return verb !== null && BRIDGE_NATIVE_VERBS[verb].desktop !== true
}
