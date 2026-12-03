import { presentDocument, presentPdf } from '../../../modules/orca-mobile-web-shell/src/index'
import {
  documentViewParamsSchema,
  pdfViewParamsSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { mobileFileMediaMime } from '../../files/media/mobile-file-media'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  createNativeHostFileHandoff,
  useNativeHostFileHandoff,
  type HostFileRequest
} from '../host-file-handoff/native-host-file-handoff'

type ViewRequest = ({ action: 'open' } & HostFileRequest) | { action: 'cancel' }

function createNativeViewer(
  handoff: ReturnType<typeof createNativeHostFileHandoff>,
  parse: (params: unknown) => ViewRequest
) {
  return {
    serve: async (params: unknown): Promise<Record<string, never>> => {
      const request = parse(params)
      if (request.action === 'open') {
        await handoff.open(request)
      } else {
        handoff.cancel()
      }
      return {}
    },
    dispose: handoff.cancel
  }
}

export function createNativePdfViewer(
  readClient: () => RpcClient | null,
  isFocused: () => boolean
) {
  const handoff = createNativeHostFileHandoff({
    folder: 'orca-pdf',
    noun: 'PDF',
    outdatedHostCode: 'native_pdf_host_outdated',
    allowEmpty: false,
    readClient,
    isFocused,
    present: (uri) => presentPdf(uri)
  })
  return createNativeViewer(handoff, (params) => pdfViewParamsSchema.parse(params))
}

// Serves native.document.view: Office files in Quick Look (iOS) or the installed app for their type (Android).
export function createNativeDocumentViewer(
  readClient: () => RpcClient | null,
  isFocused: () => boolean
) {
  const handoff = createNativeHostFileHandoff({
    folder: 'orca-document',
    noun: 'document',
    outdatedHostCode: 'native_file_host_outdated',
    allowEmpty: false,
    readClient,
    isFocused,
    // Android's viewer intent needs the type; the params schema admits only names that have one.
    present: async (uri, file) => {
      const mime = mobileFileMediaMime(file.name)
      if (!mime) {
        throw new Error('the document has no known type')
      }
      await presentDocument(uri, mime)
    }
  })
  return createNativeViewer(handoff, (params) => documentViewParamsSchema.parse(params))
}

export function useNativePdfViewer(
  hostId: string,
  sessionId: string | null
): (params: unknown) => Promise<unknown> {
  return useNativeHostFileHandoff(hostId, sessionId, createNativePdfViewer).serve
}

export function useNativeDocumentViewer(
  hostId: string,
  sessionId: string | null
): (params: unknown) => Promise<unknown> {
  return useNativeHostFileHandoff(hostId, sessionId, createNativeDocumentViewer).serve
}
