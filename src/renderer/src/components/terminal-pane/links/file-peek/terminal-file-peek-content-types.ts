import type { DirEntry } from '#shared/file-listing/directory-entry'
import type { TerminalFileContext } from '../../host-files/terminal-file-path-mapping'

export type TerminalFilePeekContent =
  | {
      kind: 'text'
      path: string
      language: string
      firstLineNumber: number
      targetLine: number | null
      lines: string[]
      truncatedLines: boolean
    }
  | { kind: 'markdown'; path: string; source: string }
  | { kind: 'image'; path: string; sizeBytes: number; fileContext: TerminalFileContext }
  | { kind: 'directory'; path: string; entries: DirEntry[]; hasMore: boolean }
  | {
      kind: 'notice'
      path: string
      reason:
        | 'binary'
        | 'too-large'
        | 'line-out-of-range'
        | 'line-too-far'
        | 'unreadable'
        | 'unsupported'
    }
