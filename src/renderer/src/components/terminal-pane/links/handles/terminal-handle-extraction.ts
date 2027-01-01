import { extractPrefixedTokenLinks } from './prefixed-token-links'

type ParsedTerminalHandleLink = {
  handle: string
  startIndex: number
  endIndex: number
}

export const TERMINAL_HANDLE_PREFIX = 'term_'
const MAX_TERMINAL_HANDLE_BODY_LENGTH = 128

export function extractTerminalHandleLinks(lineText: string): ParsedTerminalHandleLink[] {
  return extractPrefixedTokenLinks(
    lineText,
    TERMINAL_HANDLE_PREFIX,
    MAX_TERMINAL_HANDLE_BODY_LENGTH,
    (handle, startIndex, endIndex) => ({ handle, startIndex, endIndex })
  )
}
