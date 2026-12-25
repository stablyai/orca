/**
 * Maps live custom-editor session tokens to their open `fileId` strictly inside the renderer so
 * `chat.insertDraft` can resolve `relativePath` and `worktreeId` host-side without leaking paths.
 */
const fileIdBySessionToken = new Map<string, string>()

export function registerCustomEditorSessionFile(
  sessionToken: string | null,
  fileId: string | undefined
): () => void {
  if (!sessionToken || !fileId) {
    return () => {}
  }
  fileIdBySessionToken.set(sessionToken, fileId)
  return () => {
    if (fileIdBySessionToken.get(sessionToken) === fileId) {
      fileIdBySessionToken.delete(sessionToken)
    }
  }
}

export function lookupCustomEditorSessionFile(sessionToken: string | undefined): string | null {
  return sessionToken ? (fileIdBySessionToken.get(sessionToken) ?? null) : null
}
