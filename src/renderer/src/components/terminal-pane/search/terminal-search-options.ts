import type { ISearchOptions, SearchAddon } from '@xterm/addon-search'
import { safeFind } from './terminal-search-safe-find'

// xterm needs hex colors; explicit highlights stay visible over terminal themes (#612).
const TERMINAL_SEARCH_DECORATIONS = {
  matchBackground: '#5c4a00',
  matchBorder: '#5c4a00',
  matchOverviewRuler: '#ffcc00',
  activeMatchBackground: '#c4580e',
  activeMatchBorder: '#ffcf6b',
  activeMatchColorOverviewRuler: '#ff9900'
}

export type SearchState = {
  query: string
  caseSensitive: boolean
  regex: boolean
  wholeWord?: boolean
}
export type SearchNavigationDirection = 'next' | 'previous'

// Why shared: the addon only moves the active highlight and fires onDidChangeResults when the call carries decorations.
export function buildTerminalSearchOptions(
  state: Omit<SearchState, 'query'> & { incremental?: boolean }
): ISearchOptions {
  return {
    caseSensitive: state.caseSensitive,
    regex: state.regex,
    wholeWord: state.wholeWord === true,
    incremental: state.incremental ?? false,
    decorations: TERMINAL_SEARCH_DECORATIONS
  }
}

export function navigateTerminalSearch(
  addon: SearchAddon,
  direction: SearchNavigationDirection,
  state: SearchState
): boolean {
  const method = direction === 'next' ? 'findNext' : 'findPrevious'
  return safeFind(
    (term, options) => addon[method](term, options),
    state.query,
    buildTerminalSearchOptions(state)
  )
}
