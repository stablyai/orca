import type { BridgeHostFileVerb } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { createNativeFileSharer, createNativeVideoSaver } from '../file-sharing/native-file-share'
import {
  createNativeDocumentViewer,
  createNativePdfViewer
} from '../document-viewing/native-document-view'
import { createNativePdfThumbnailer } from '../document-viewing/native-pdf-thumbnail'
import { useNativeHostFileHandoff } from './native-host-file-handoff'

function createNativeHostFileVerbs(readClient: () => RpcClient | null, isFocused: () => boolean) {
  const pdf = createNativePdfViewer(readClient, isFocused)
  const document = createNativeDocumentViewer(readClient, isFocused)
  const share = createNativeFileSharer(readClient, isFocused)
  const thumbnail = createNativePdfThumbnailer(readClient)
  const video = createNativeVideoSaver(readClient, isFocused)
  return {
    serve: (verb: BridgeHostFileVerb, params: unknown): Promise<unknown> =>
      verb === 'native.pdf.view'
        ? pdf.serve(params)
        : verb === 'native.document.view'
          ? document.serve(params)
          : verb === 'native.pdf.thumbnail'
            ? thumbnail.serve(params)
            : verb === 'native.video.save'
              ? video.serve(params)
              : share.serve(params),
    dispose: () => {
      pdf.dispose()
      document.dispose()
      share.dispose()
      thumbnail.dispose()
      video.dispose()
    }
  }
}

/** Share one host-client and focus subscription across PDF, Office document, share and video save handoffs. */
export function useNativeHostFileVerbs(hostId: string, sessionId: string | null) {
  return useNativeHostFileHandoff(hostId, sessionId, createNativeHostFileVerbs).serve
}
