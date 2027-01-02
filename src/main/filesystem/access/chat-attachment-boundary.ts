/** The chat attachment store as file access sees it; the store registers itself as it opens. */
export type ChatAttachmentBoundary = {
  rootDir: string
  /** Whether `filePath` has the shape of a committed file in a store at `root`. */
  isStoredFile: (root: string, filePath: string) => boolean
}

let boundary: ChatAttachmentBoundary | null = null

export function setChatAttachmentBoundary(next: ChatAttachmentBoundary | null): void {
  boundary = next
}

/** Null while no store is open: nothing is readable as a chat attachment then. */
export function getChatAttachmentBoundary(): ChatAttachmentBoundary | null {
  return boundary
}
