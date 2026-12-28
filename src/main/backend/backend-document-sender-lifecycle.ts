import type { BackendDocumentBinding } from '#shared/backend/backend-service-contract'

const MAX_REMEMBERED_CLEANED_DOCUMENTS = 1024

export function backendDocumentConnectionId(webContentsId: number, documentId: string): string {
  return `desktop-renderer:${webContentsId}:${documentId}`
}

export type BackendDocumentSenderLifecycleDeps = {
  cleanupConnection: (connectionId: string) => void
  cleanupSender: (senderId: number) => void
}

/**
 * Single backend owner for document-scoped sender cleanup: retires each document's sender once
 * and prevents delayed control-pipe cleanups from tearing down a newer page on the same WebContents.
 */
export class BackendDocumentSenderLifecycle {
  private readonly currentDocumentBySender = new Map<number, string>()
  private readonly cleanedDocuments = new Set<string>()

  constructor(private readonly deps: BackendDocumentSenderLifecycleDeps) {}

  onAdmit(binding: BackendDocumentBinding): void {
    const previousDocumentId = this.currentDocumentBySender.get(binding.webContentsId)
    if (previousDocumentId !== undefined && previousDocumentId !== binding.id) {
      this.cleanupDocument(previousDocumentId, binding.webContentsId)
    }
    this.currentDocumentBySender.set(binding.webContentsId, binding.id)
  }

  onRetire(binding: BackendDocumentBinding): void {
    this.cleanupDocument(binding.id, binding.webContentsId)
  }

  onControlCleanup(params: { connectionId: string; senderId?: number; documentId?: string }): void {
    this.deps.cleanupConnection(params.connectionId)
    const { senderId, documentId } = params
    if (senderId === undefined) {
      return
    }
    const current = this.currentDocumentBySender.get(senderId)
    if (documentId !== undefined) {
      if (
        this.cleanedDocuments.has(documentId) ||
        (current !== undefined && current !== documentId)
      ) {
        return
      }
      this.recordCleaned(documentId)
      if (current === documentId) {
        this.currentDocumentBySender.delete(senderId)
      }
      this.deps.cleanupSender(senderId)
      return
    }
    // A delayed senderId-only cleanup must never destroy a live admitted document's sender.
    if (current !== undefined) {
      return
    }
    this.deps.cleanupSender(senderId)
  }

  dispose(): void {
    this.currentDocumentBySender.clear()
    this.cleanedDocuments.clear()
  }

  private cleanupDocument(documentId: string, senderId: number): void {
    this.deps.cleanupConnection(backendDocumentConnectionId(senderId, documentId))
    if (this.cleanedDocuments.has(documentId)) {
      return
    }
    this.recordCleaned(documentId)
    if (this.currentDocumentBySender.get(senderId) === documentId) {
      this.currentDocumentBySender.delete(senderId)
      this.deps.cleanupSender(senderId)
    }
  }

  private recordCleaned(documentId: string): void {
    this.cleanedDocuments.add(documentId)
    if (this.cleanedDocuments.size > MAX_REMEMBERED_CLEANED_DOCUMENTS) {
      const oldest = this.cleanedDocuments.values().next().value
      if (oldest !== undefined) {
        this.cleanedDocuments.delete(oldest)
      }
    }
  }
}
