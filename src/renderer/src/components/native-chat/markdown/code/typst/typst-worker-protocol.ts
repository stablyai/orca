export type TypstWorkerRequest = { id: number; source: string }

export type TypstWorkerResponse =
  /** The engine and its fonts, or a package, are in: what follows is the document's own time. */
  | { type: 'ready' }
  | { type: 'downloading' }
  | { type: 'drawn'; id: number; svg: string; width: number; height: number }
  /** `passing`: the same block may draw next time, in a new worker. */
  | { type: 'failed'; id: number; message: string; passing?: boolean }
