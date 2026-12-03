// Memory only: a receipt with no reader attached is dropped, and a lost one leaves "Sending…" until the echo.

type ClaudeSendReceiptReader = (clientMessageId: string) => void

const readersBySession = new Map<string, Set<ClaudeSendReceiptReader>>()

/** One transcript on this desktop; receipts for the chat are admitted while any is attached. */
export function attachClaudeSendReceiptReader(
  sessionId: string,
  reader: ClaudeSendReceiptReader
): () => void {
  const readers = readersBySession.get(sessionId) ?? new Set()
  readers.add(reader)
  readersBySession.set(sessionId, readers)
  return () => {
    readers.delete(reader)
    if (readers.size === 0 && readersBySession.get(sessionId) === readers) {
      readersBySession.delete(sessionId)
    }
  }
}

export function hasClaudeSendReceiptReader(sessionId: string): boolean {
  return readersBySession.has(sessionId)
}

/** Returns how many readers it reached; zero means it was not admitted. */
export function publishClaudeSendReceipt(sessionId: string, clientMessageId: string): number {
  const readers = readersBySession.get(sessionId)
  if (!readers) {
    return 0
  }
  for (const reader of readers) {
    try {
      reader(clientMessageId)
    } catch (error) {
      console.warn('[claude] dropping a send receipt for a failed reader', sessionId, error)
    }
  }
  return readers.size
}
