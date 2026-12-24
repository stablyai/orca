import { protocol } from 'electron'
import { DOC_PREVIEW_SCHEME } from '../../../shared/document-preview/doc-preview-scheme'

/** Register before Electron readiness freezes scheme privileges. */
export function registerDocPreviewSchemePrivileges(
  additionalSchemes: Electron.CustomScheme[] = []
): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: DOC_PREVIEW_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true
      }
    },
    ...additionalSchemes
  ])
}
