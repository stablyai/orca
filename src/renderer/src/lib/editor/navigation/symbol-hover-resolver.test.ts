import { describe, expect, it, vi } from 'vitest'
import type { DefinitionSearchHost } from './symbol-definition-resolver'
import { extractDeclarationSnippet, resolveSymbolHoverPreview } from './symbol-hover-resolver'

const requestAt = (
  relativePath: string,
  sourceText: string,
  lineNumber: number,
  symbolName: string,
  languageId: string
) => {
  const lines = sourceText.split('\n')
  const lineText = lines[lineNumber - 1]
  return {
    worktreePath: '/repo',
    filePath: `/repo/${relativePath}`,
    relativePath,
    languageId,
    sourceText,
    lineText,
    lineNumber,
    column: lineText.lastIndexOf(symbolName) + 2,
    symbolName
  }
}

describe('hover doc comments respect the language comment syntax', () => {
  it('does not read a C/C++ preprocessor line above a declaration as its docs', async () => {
    const files: Record<string, string> = {
      '/repo/include/net/codec.hpp': '#pragma once\n#include <cstdint>\nint decodeFrame(int len);\n'
    }
    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (p in files ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }
    const source = '#include "net/codec.hpp"\nint run() { return decodeFrame(8); }\n'
    const hover = await resolveSymbolHoverPreview(
      requestAt('src/net/codec.cpp', source, 2, 'decodeFrame', 'cpp'),
      host,
      () => 'cpp'
    )
    expect(hover?.docComment).toBeNull()
    expect(hover?.signature).toBe('int decodeFrame(int len);')
  })

  it('keeps `#` docs for languages where it starts a comment and skips it elsewhere', async () => {
    const python = ['# Loads the config.', 'def load():', '    return 1'].join('\n')
    expect(extractDeclarationSnippet(python, 2, 'python')?.docComment).toBe('Loads the config.')
    const typescript = ['class Counter {', '  #count = 0', '  increment() {'].join('\n')
    expect(extractDeclarationSnippet(typescript, 3, 'ecmascript')?.docComment).toBeNull()
  })

  it('still shows `#` docs on a Python hover resolved through production wiring', async () => {
    const files: Record<string, string> = {
      '/repo/app/main.py': '# Loads the config.\ndef load():\n    return 1\n\nload()\n'
    }
    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (p in files ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }
    const hover = await resolveSymbolHoverPreview(
      requestAt('app/main.py', files['/repo/app/main.py'], 5, 'load', 'python'),
      host,
      () => 'python'
    )
    expect(hover?.docComment).toBe('Loads the config.')
  })

  it('reads the comment syntax from the declaring file, not the hovered one', async () => {
    const files: Record<string, string> = {
      '/repo/app/config.py': '# Loads the config.\ndef load():\n    return 1\n'
    }
    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (p in files ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }
    const source = "import { load } from './config.py'\nload()\n"
    const hover = await resolveSymbolHoverPreview(
      requestAt('app/main.ts', source, 2, 'load', 'typescript'),
      host,
      () => 'python'
    )
    expect(hover?.docComment).toBe('Loads the config.')
  })
})
