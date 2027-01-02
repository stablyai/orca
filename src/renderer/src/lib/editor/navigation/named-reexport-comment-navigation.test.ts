import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'

describe('named re-export navigation with comments', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  const files: Record<string, string> = {
    '/repo/src/math.ts': [
      'export const add = (a: number, b: number) => a + b',
      'export const sum = (a: number, b: number) => a + b'
    ].join('\n')
  }

  const resolveFromSource = async (
    sourceText: string,
    lineText: string,
    lineNumber: number,
    symbolName: string,
    column = lineText.lastIndexOf(symbolName) + 1
  ) => {
    // An empty search means only direct resolution can produce a target.
    const host: DefinitionSearchHost = {
      searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
      pathsExist: async (paths) => paths.map((p) => p in files),
      readFile: async (filePath) => (files[filePath] ? { content: files[filePath] } : null)
    }
    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/index.ts',
        relativePath: 'src/index.ts',
        languageId: 'typescript',
        sourceText,
        lineText,
        lineNumber,
        column,
        symbolName
      },
      host
    )
    return targets.map((t) => `${t.relativePath}:${t.line}`)
  }

  it('resolves re-exports whose comments contain semicolons or closing braces', async () => {
    const source = 'export { add /* legacy; kept */ as sum } from "./math"'
    expect(await resolveFromSource(source, source, 1, 'sum')).toEqual(['src/math.ts:1'])

    const braceComment = 'export { add /* } legacy } */ as sum } from "./math"'
    expect(await resolveFromSource(braceComment, braceComment, 1, 'add')).toEqual(['src/math.ts:1'])
  })

  it('resolves multiline re-exports with commented-out lines and spaced comments around tokens', async () => {
    const source = [
      'const marker = "/*"',
      'export /* legacy; kept */ {',
      '  // old; see #1',
      '  add /* alias } */ as sum,',
      '} from "./math"'
    ].join('\n')
    const lines = source.split('\n')
    expect(await resolveFromSource(source, lines[3], 4, 'sum')).toEqual(['src/math.ts:1'])
    expect(await resolveFromSource(source, lines[3], 4, 'add')).toEqual(['src/math.ts:1'])
  })
})
