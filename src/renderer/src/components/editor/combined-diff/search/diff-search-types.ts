import type { IRange } from 'monaco-editor'

export type Side = 'original' | 'modified'
export type SearchPosition = {
  key: string
  side: Side
  lineNumber: number
  column: number
  hit?: { localIndex: number; sectionCount: number; uncommittedPath?: string }
}
export type SearchSelection = { key: string; side: Side; range: IRange }
export type SearchQuery = {
  text: string
  matchCase: boolean
  wholeWord: boolean
  regex: boolean
  selection?: SearchSelection
}

export type Lines = { start: number; end: number } // One-based, exclusive end.
export type Change = Record<Side, Lines>
export type DiffLayout = {
  changes: Change[]
  hidden: Record<Side, Lines[]>
  inline: boolean
}

export type SectionRequest = {
  query: SearchQuery
  original: string
  modified: string
  ignoreTrimWhitespace: boolean
  inline: boolean
  layout?: DiffLayout
}

export type Match = { original?: IRange; modified?: IRange }
export type SectionResult = { layout: DiffLayout; matches: Match[] }
