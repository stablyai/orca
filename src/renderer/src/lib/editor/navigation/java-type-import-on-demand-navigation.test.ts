import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearComposerPsr4Cache } from './language-import-resolvers'
import { clearJavaSiblingDirCache } from './package-sibling-resolver'
import { findJavaLocalSymbolImport } from './polyglot-import-resolvers'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'

const FILES: Record<string, string> = {
  '/repo/src/main/java/app/Main.java': [
    'package app;',
    'import com.acme.Outer.*;',
    'class Main { Mode mode = Mode.FAST; }',
    ''
  ].join('\n'),
  '/repo/src/main/java/com/acme/Outer.java': [
    'package com.acme;',
    'public class Outer {',
    '  public enum Mode { FAST, SLOW }',
    '}',
    ''
  ].join('\n')
}

describe('Java type-import-on-demand navigation', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearComposerPsr4Cache()
    clearJavaSiblingDirCache()
  })

  it('probes the imported type file for `import q.Outer.*` nested types', () => {
    const match = findJavaLocalSymbolImport(
      'package app;\nimport com.acme.Outer.*;\n',
      'src/main/java/app/Main.java',
      'Mode'
    )
    expect(match?.isWildcard).toBe(true)
    expect(match?.candidates).toContain('src/main/java/com/acme/Outer.java')
  })

  it('keeps every package candidate of a file with many wildcard imports', () => {
    const imports = Array.from({ length: 12 }, (_, index) => `import com.acme.p${index}.*;`)
    const match = findJavaLocalSymbolImport(
      ['package app;', ...imports, ''].join('\n'),
      'src/main/java/app/Main.java',
      'Mode'
    )
    expect(match?.candidates).toContain('src/main/java/com/acme/p11/Mode.java')
  })

  it('opens the declaring class for a nested type imported with a type-import-on-demand', async () => {
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (filePath) => (FILES[filePath] ? { content: FILES[filePath] } : null),
      pathsExist: async (paths) => paths.map((path) => path in FILES)
    }
    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/main/java/app/Main.java',
        relativePath: 'src/main/java/app/Main.java',
        languageId: 'java',
        sourceText: FILES['/repo/src/main/java/app/Main.java'],
        lineText: 'class Main { Mode mode = Mode.FAST; }',
        lineNumber: 3,
        column: 15,
        symbolName: 'Mode',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(targets.map((target) => `${target.relativePath}:${target.line}`)).toEqual([
      'src/main/java/com/acme/Outer.java:3'
    ])
  })
})
