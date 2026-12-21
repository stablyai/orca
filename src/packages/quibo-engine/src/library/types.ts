import type { Queryable } from '../contracts'

export const LIBRARY_KINDS = ['knowledge', 'skill', 'agent', 'rule', 'learning'] as const
export type LibraryKind = (typeof LIBRARY_KINDS)[number]

/** `org` for the org-wide checkout, `repo:<name>` for one repo's checkout. */
export type LibrarySource = string

export type LibraryEntry = {
  id: string
  source: LibrarySource
  kind: LibraryKind
  path: string
  title: string
  summary: string
  body: string
  /** Content hash, so a run can record which version it used. */
  version: string
}

export type LibraryQuery = {
  text?: string
  kind?: LibraryKind
  source?: LibrarySource
  limit?: number
}

export type LibraryStore = {
  /** Makes the source hold exactly these entries; rows for files gone from git are dropped. */
  replaceSource: (source: LibrarySource, entries: LibraryEntry[]) => Promise<void>
  search: (query: LibraryQuery) => Promise<LibraryEntry[]>
  clear: () => Promise<void>
}

export type LibraryDatabase = Pick<Queryable, 'query'> & {
  transaction: <T>(work: (tx: Queryable) => Promise<T>) => Promise<T>
}
