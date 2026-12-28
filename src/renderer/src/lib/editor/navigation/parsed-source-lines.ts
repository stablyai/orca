import { ownRetainedString } from '#shared/text/own-retained-string'
import type { SymbolDefinitionSite } from './tree-sitter-runtime'

/** Reads 1-based lines of a parsed file; symbols on one long line share a single copy of it. */
export function createParsedLineReader(content: string): (line: number) => string {
  let lines: string[] | undefined
  const copies = new Map<number, string>()
  return (line) => {
    let copy = copies.get(line)
    if (copy === undefined) {
      lines ??= content.split('\n')
      copy = ownRetainedString(lines[line - 1] ?? '')
      copies.set(line, copy)
    }
    return copy
  }
}

export function withLineContent(
  sites: readonly SymbolDefinitionSite[],
  content: string
): SymbolDefinitionSite[] {
  const readLine = createParsedLineReader(content)
  return sites.map((site) => ({ ...site, lineContent: readLine(site.line) }))
}
