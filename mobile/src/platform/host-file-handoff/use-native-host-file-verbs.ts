import type { BridgeHostFileVerb } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { useNativeFileSharer } from '../file-sharing/native-file-share'
import {
  useNativeDocumentViewer,
  useNativePdfViewer
} from '../document-viewing/native-document-view'

/** The verbs that download a workspace file for a system viewer or sheet: PDFs and Office files to view, any file to share. */
export function useNativeHostFileVerbs(hostId: string, sessionId: string | null) {
  const servePdfView = useNativePdfViewer(hostId, sessionId)
  const serveDocumentView = useNativeDocumentViewer(hostId, sessionId)
  const serveFileShare = useNativeFileSharer(hostId, sessionId)
  return (verb: BridgeHostFileVerb, params: unknown): Promise<unknown> =>
    verb === 'native.pdf.view'
      ? servePdfView(params)
      : verb === 'native.document.view'
        ? serveDocumentView(params)
        : serveFileShare(params)
}
