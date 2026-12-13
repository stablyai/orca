import type * as Monaco from 'monaco-editor'
import { arkTsLexerInput, isArkTs } from '../syntax-highlighting/arkts'

class MarkdownState implements Monaco.languages.IState {
  constructor(
    readonly inner: Monaco.languages.IState & {
      orcaSpliceLines?(changes: readonly Monaco.editor.IModelContentChange[]): void
    },
    readonly fence = '',
    readonly arkTs = false
  ) {}

  orcaSpliceLines(changes: readonly Monaco.editor.IModelContentChange[]): void {
    this.inner.orcaSpliceLines?.(changes)
  }

  clone(): MarkdownState {
    return new MarkdownState(this.inner.clone(), this.fence, this.arkTs)
  }

  equals(other: Monaco.languages.IState): boolean {
    return (
      other instanceof MarkdownState &&
      this.fence === other.fence &&
      this.arkTs === other.arkTs &&
      this.inner.equals(other.inner)
    )
  }
}

export function withArkTsFences(
  provider: Monaco.languages.TokensProvider
): Monaco.languages.TokensProvider {
  return {
    getInitialState: () => new MarkdownState(provider.getInitialState()),
    tokenize(line, state: MarkdownState) {
      let { fence, arkTs } = state
      const marker = /^\s*(`{3,}|~{3,})\s*(\S*)/.exec(line)
      if (fence) {
        if (marker?.[1].startsWith(fence) && !marker[2]) {
          fence = ''
          arkTs = false
        } else if (arkTs) {
          line = arkTsLexerInput(line)
        }
      } else if (marker) {
        fence = marker[1]
        arkTs = isArkTs(marker[2].toLowerCase())
        if (arkTs) {
          // Pierre recognizes ts fences. Preserve every source column for Monaco.
          line = line.replace(marker[2], 'ts'.padEnd(marker[2].length))
        }
      }
      const { tokens, endState } = provider.tokenize(line, state.inner)
      return { tokens, endState: new MarkdownState(endState, fence, arkTs) }
    }
  }
}
