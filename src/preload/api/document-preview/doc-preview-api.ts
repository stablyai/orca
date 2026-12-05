import type {
  DocPreviewExternalLink,
  DocPreviewFailure
} from '../../../shared/document-preview/doc-preview-scheme'
import type { DocPreviewTrustedDirectory } from '../../../shared/document-preview/doc-preview-trusted-directory'

export type DocPreviewGrantOwner = {
  kind: 'runtime'
  environmentId: string
  worktreeSelector: string
  worktreeRoot: string
  fileAccess?: 'terminal-artifact'
}

export type DocPreviewGrantRequest = {
  owner: DocPreviewGrantOwner
  /** Directory that relative preview URLs resolve against. */
  requestBase: string
  /** Initial filesystem authority; always the opened document's directory. */
  root: string
  entryRelativePath: string
  browserPageId: string
}

export type DocPreviewApi = {
  docPreview: {
    mintGrant: (request: DocPreviewGrantRequest) => Promise<{ grantId: string; url: string }>
    revokeGrant: (grantId: string) => Promise<boolean>
    /** `remember` also trusts the folder for later previews of the same workspace on the same host. */
    authorizeDirectory: (
      grantId: string,
      relativePath: string,
      remember?: boolean
    ) => Promise<boolean>
    forgetTrustedDirectory: (entry: DocPreviewTrustedDirectory) => Promise<boolean>
    onExternalLink: (callback: (payload: DocPreviewExternalLink) => void) => () => void
    onLoadFailure: (callback: (payload: DocPreviewFailure) => void) => () => void
  }
}
