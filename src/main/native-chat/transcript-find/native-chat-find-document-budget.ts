const DOCUMENT_BYTE_LIMIT = 64 * 1024 * 1024

export class NativeChatFindDocumentBudget {
  private bytes = 0

  retain(entryId: string): void {
    this.bytes += 160 + entryId.length * 2
    if (this.bytes > DOCUMENT_BYTE_LIMIT) {
      throw new Error('Chat find exceeds its read budget')
    }
  }
}
