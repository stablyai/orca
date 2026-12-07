import { useMemo } from 'react'
import { parseExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import {
  NativeVerbError,
  useNativeVerbs,
  type NativeVerbReason,
  type NativeVerbs
} from '../../mobile-web-shell/bridge/native-capabilities/use-native-verbs'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { translate } from '../../i18n/mobile-i18n'
import {
  DocumentHostOutdatedError,
  DocumentOpenRefusedError,
  type DocumentKind,
  type DocumentOpener
} from './document-opener-contract'

type OpenParams = Parameters<NativeVerbs['openPdf']>[0]

const VIEWERS: Record<
  DocumentKind,
  {
    granted: (verbs: NativeVerbs) => boolean
    open: (verbs: NativeVerbs, params: OpenParams) => Promise<void>
    cancel: (verbs: NativeVerbs) => Promise<void>
    noViewer: NativeVerbReason
    hostOutdated: NativeVerbReason
    noViewerMessage: () => string
    failedMessage: () => string
  }
> = {
  pdf: {
    granted: (verbs) => verbs.canOpenPdf,
    open: (verbs, params) => verbs.openPdf(params),
    cancel: (verbs) => verbs.cancelPdf(),
    noViewer: 'native_pdf_no_viewer',
    hostOutdated: 'native_pdf_host_outdated',
    noViewerMessage: () =>
      translate('files.pdfPreview.noViewer', 'No app on this phone can open PDFs'),
    failedMessage: () => translate('files.pdfPreview.openFailed', 'Unable to open this PDF')
  },
  office: {
    granted: (verbs) => verbs.canOpenDocuments,
    open: async (verbs, params) => {
      if ('artifact' in params) {
        throw new Error('Office previews only support workspace files and chat attachments')
      }
      await verbs.openDocument(params)
    },
    cancel: (verbs) => verbs.cancelDocument(),
    noViewer: 'native_document_no_viewer',
    hostOutdated: 'native_file_host_outdated',
    noViewerMessage: () =>
      translate('files.documentPreview.noViewer', 'No app on this phone can open this document'),
    failedMessage: () =>
      translate('files.documentPreview.openFailed', 'Unable to open this document')
  }
}

// Older shells lack the verb, so callers get null and ask for an app update instead.
export function useDocumentOpener(kind: DocumentKind): DocumentOpener | null {
  const verbs = useNativeVerbs()
  const server = parseExecutionHostId(useWorkspaceExecutionHost())
  const executionHost = server?.kind === 'runtime' ? server.id : undefined
  return useMemo(() => {
    const viewer = VIEWERS[kind]
    if (!viewer.granted(verbs)) {
      return null
    }
    return {
      open: async (file) => {
        try {
          await viewer.open(verbs, { ...file, ...(executionHost ? { executionHost } : {}) })
        } catch (error) {
          if (error instanceof NativeVerbError && error.reason === 'native_verb_params') {
            if ('attachmentPath' in file) {
              throw new DocumentOpenRefusedError(
                translate(
                  'files.documentPreview.attachmentNeedsUpdate',
                  'Update Orca Mobile to open chat attachments in another app.'
                )
              )
            }
            if ('artifact' in file) {
              throw new DocumentOpenRefusedError(
                translate('files.pdfPreview.updateRequired', 'Update Orca Mobile to open PDFs')
              )
            }
          }
          if (error instanceof NativeVerbError && error.reason === viewer.noViewer) {
            throw new DocumentOpenRefusedError(viewer.noViewerMessage())
          }
          if (error instanceof NativeVerbError && error.reason === viewer.hostOutdated) {
            throw new DocumentHostOutdatedError()
          }
          // The shell refuses files over the download cap; retrying cannot shrink them.
          if (error instanceof NativeVerbError && error.reason === 'native_media_too_large') {
            throw new DocumentOpenRefusedError(
              translate(
                'files.documentPreview.tooLarge',
                'Files larger than 256 MB can’t be opened on the phone'
              )
            )
          }
          throw new Error(viewer.failedMessage())
        }
      },
      cancel: () => {
        void viewer.cancel(verbs).catch(() => {})
      }
    }
  }, [kind, verbs, executionHost])
}
