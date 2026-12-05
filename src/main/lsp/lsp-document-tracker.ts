import type { LspDocumentChange, LspDocumentContext } from '../../shared/lsp-types'

export type TrackedDocument = LspDocumentContext & { documentIds: Set<string> }

function documentReferenceId(args: { filePath: string; documentId?: string }): string {
  return args.documentId ?? `legacy:${args.filePath}`
}

export class LspDocumentTracker {
  private readonly openDocuments = new Map<string, Map<string, TrackedDocument>>()

  has(sessionKey: string, filePath: string): boolean {
    return this.openDocuments.get(sessionKey)?.has(filePath) ?? false
  }

  trackOpen(sessionKey: string, args: LspDocumentContext): void {
    const documents = this.openDocuments.get(sessionKey) ?? new Map<string, TrackedDocument>()
    const existing = documents.get(args.filePath)
    const documentIds = existing?.documentIds ?? new Set<string>()
    documentIds.add(documentReferenceId(args))
    documents.set(args.filePath, {
      ...args,
      documentIds
    })
    this.openDocuments.set(sessionKey, documents)
  }

  get(sessionKey: string, filePath: string): TrackedDocument | undefined {
    return this.openDocuments.get(sessionKey)?.get(filePath)
  }

  updateContent(sessionKey: string, args: LspDocumentChange): TrackedDocument | undefined {
    const documents = this.openDocuments.get(sessionKey)
    const tracked = documents?.get(args.filePath)
    if (!tracked) {
      return undefined
    }
    tracked.content = args.content
    return tracked
  }

  release(sessionKey: string, args: { filePath: string; documentId?: string }): boolean {
    const documents = this.openDocuments.get(sessionKey)
    if (!documents) {
      return true
    }
    const tracked = documents.get(args.filePath)
    if (!tracked) {
      return true
    }
    tracked.documentIds.delete(documentReferenceId(args))
    if (tracked.documentIds.size > 0) {
      return false
    }
    documents.delete(args.filePath)
    if (documents.size === 0) {
      this.openDocuments.delete(sessionKey)
    }
    return true
  }

  list(sessionKey: string): Iterable<TrackedDocument> {
    return this.openDocuments.get(sessionKey)?.values() ?? []
  }

  clear(): void {
    this.openDocuments.clear()
  }
}
