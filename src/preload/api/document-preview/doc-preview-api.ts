import type {
  DocPreviewExternalLink,
  DocPreviewFailure
} from '../../../shared/document-preview/doc-preview-scheme'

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
  /** Opened by a person's gesture, so reads may wake an idle relayed WSL host. */
  wake?: boolean
}

export type DocPreviewApi = {
  docPreview: {
    mintGrant: (request: DocPreviewGrantRequest) => Promise<{ grantId: string; url: string }>
    revokeGrant: (grantId: string) => Promise<boolean>
    authorizeDirectory: (grantId: string, relativePath: string) => Promise<boolean>
    onExternalLink: (callback: (payload: DocPreviewExternalLink) => void) => () => void
    onLoadFailure: (callback: (payload: DocPreviewFailure) => void) => () => void
  }
}
