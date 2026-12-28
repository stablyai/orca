export type SessionParseCachePersistenceOptions = {
  // The legacy JSON file; the database sits beside it.
  filePath: string
  appVersion: string
}

let options: SessionParseCachePersistenceOptions | null = null

/** Main passes cache options to the scanner child without opening the database. */
export function configureSessionParseCachePersistence(
  next: SessionParseCachePersistenceOptions
): void {
  options = { ...next }
}

export function getSessionParseCachePersistenceOptions(): SessionParseCachePersistenceOptions | null {
  return options ? { ...options } : null
}

export function clearSessionParseCachePersistenceOptions(): void {
  options = null
}
