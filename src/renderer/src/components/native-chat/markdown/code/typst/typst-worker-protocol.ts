export type TypstWorkerRequest = { id: number; source: string }

export type TypstWorkerResponse =
  /** The engine and its fonts are in: what follows is the document's own time. */
  | { type: 'ready' }
  | { type: 'drawn'; id: number; svg: string; width: number; height: number }
  | { type: 'failed'; id: number; message: string }
