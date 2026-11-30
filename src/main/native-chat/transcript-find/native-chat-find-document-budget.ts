const DOCUMENT_BYTE_LIMIT = 64 * 1024 * 1024

export class NativeChatFindDocumentBudget {
  private bytes = 0

  retain(entryId: string): void {
    const bytes = this.bytes + documentBytes(entryId)
    if (bytes > DOCUMENT_BYTE_LIMIT) {
      throw new Error('Chat find exceeds its read budget')
    }
    this.bytes = bytes
  }

  release(entryId: string): void {
    this.bytes -= documentBytes(entryId)
  }
}

function documentBytes(entryId: string): number {
  return 160 + entryId.length * 2
}
