import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearComposerPsr4Cache } from './language-import-resolvers'
import { clearJavaSiblingDirCache } from './package-sibling-resolver'
import { findCppLocalSymbolCandidates } from './polyglot-import-resolvers'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'

describe('Python, Java, and C/C++ direct import & sibling resolution (zero ripgrep)', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearComposerPsr4Cache()
    clearJavaSiblingDirCache()
  })

  it('resolves C/C++ paired header/source files (`src/ <-> include/`) and local `#include "..."` while blocking traversal/absolute paths', async () => {
    const files: Record<string, string> = {
      '/repo/include/net/codec.hpp': [
        '// Decodes a wire frame.',
        'int decodeFrame(int len);',
        ''
      ].join('\n')
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }

    const cppSrc = `#include "net/codec.hpp"\nint run() { return decodeFrame(8); }\n`
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/net/codec.cpp',
        relativePath: 'src/net/codec.cpp',
        languageId: 'cpp',
        sourceText: cppSrc,
        lineText: 'int run() { return decodeFrame(8); }',
        lineNumber: 2,
        column: 22,
        symbolName: 'decodeFrame'
      },
      host,
      () => 'cpp'
    )
    expect(hover?.locationLabel).toBe('include/net/codec.hpp:2')
    expect(hover?.docComment).toBe('Decodes a wire frame.')
    expect(searchFiles).not.toHaveBeenCalled()

    // Absolute & escaping `#include` directives must be rejected.
    const bad = findCppLocalSymbolCandidates(
      `#include "/etc/passwd"\n#include "../../../secret.h"\n`,
      'src/app.cpp',
      'x'
    )
    expect(bad?.candidates.some((c) => c.includes('passwd') || c.includes('secret'))).toBe(false)
  })

  it('resolves Python multiline imports with parenthesized comments and backslash continuations', async () => {
    const files: Record<string, string> = {
      '/repo/app/__init__.py': '',
      '/repo/app/billing.py': [
        'def legacy_charge():',
        '    return 1',
        '',
        'def refund():',
        '    """Issues a refund."""',
        '    return 2',
        ''
      ].join('\n'),
      '/repo/app/auth.py': ['def verify():', '    return True', ''].join('\n'),
      '/repo/app/other.py': ['def refund():', '    return 99', ''].join('\n'),
      '/repo/app/pkg/__init__.py': ['example = "#\\', 'from .other import \\', 'refund#"', ''].join(
        '\n'
      ),
      '/repo/app/pkg/refund.py': ['def run():', '    return 3', ''].join('\n'),
      '/repo/app/reexp/__init__.py': [
        '# comment mentioning """',
        '"""package docstring"""',
        'from ..billing import refund',
        ''
      ].join('\n'),
      '/repo/app/reexp/refund.py': ['def shadow():', '    return 4', ''].join('\n')
    }
    const searchFiles = vi.fn(async () => ({
      files: [{ filePath: '/repo/app/other.py', relativePath: 'app/other.py', matches: [] }],
      totalMatches: 1,
      truncated: false
    }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (p in files ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }

    const resolveCase = async (relativePath: string, sourceText: string, symbolName: string) => {
      const lines = sourceText.split(/\r?\n/)
      const lineNumber = lines.length
      const lineText = lines[lineNumber - 1]
      const request = {
        worktreePath: '/repo',
        filePath: `/repo/${relativePath}`,
        relativePath,
        languageId: 'python',
        sourceText,
        lineText,
        lineNumber,
        column: lineText.indexOf(symbolName) + 1,
        symbolName
      }
      const defs = await resolveSymbolDefinitions(request, host)
      const hover = await resolveSymbolHoverPreview(request, host, () => 'python')
      return {
        defs: defs.map((d) => `${d.relativePath}:${d.line}`),
        hover: hover?.locationLabel ?? null
      }
    }

    // 1. Absolute parenthesized import with `)` inside `# TODO(alice):` and opening-line comments.
    const absCommentParen = [
      'from app.billing import (  # core helpers (v2)',
      '    legacy_charge,  # TODO(alice): remove after v2',
      '    refund,',
      ')',
      'refund()'
    ].join('\n')
    expect(await resolveCase('app/main.py', absCommentParen, 'refund')).toEqual({
      defs: ['app/billing.py:4'],
      hover: 'app/billing.py:4'
    })

    // 2. Relative parenthesized import with `)` and a trailing `\` inside `#` comments + alias.
    const relCommentParen = [
      'from .billing import (',
      '    legacy_charge,  # deprecated (use refund) C:\\',
      '    refund as issue_refund,',
      ')',
      'issue_refund()'
    ].join('\n')
    expect(await resolveCase('app/rel.py', relCommentParen, 'issue_refund')).toEqual({
      defs: ['app/billing.py:4'],
      hover: 'app/billing.py:4'
    })

    // 3. Backslash-continued absolute & relative `from ... import` (including CRLF) + `import ..., \`.
    const absBackslash = [
      'from app.billing import \\',
      '    legacy_charge, \\',
      '    refund  # v2 API',
      'refund()'
    ].join('\r\n')
    expect(await resolveCase('app/bs_abs.py', absBackslash, 'refund')).toEqual({
      defs: ['app/billing.py:4'],
      hover: 'app/billing.py:4'
    })

    const relBackslash = [
      'from .billing import \\',
      '    legacy_charge, \\',
      '    refund',
      'refund()'
    ].join('\n')
    expect(await resolveCase('app/bs_rel.py', relBackslash, 'refund')).toEqual({
      defs: ['app/billing.py:4'],
      hover: 'app/billing.py:4'
    })

    const importBackslash = [
      'import app.billing as billing, \\',
      '    app.auth as auth_mod',
      'auth_mod'
    ].join('\n')
    const modDefs = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/app/bs_mod.py',
        relativePath: 'app/bs_mod.py',
        languageId: 'python',
        sourceText: importBackslash,
        lineText: 'auth_mod',
        lineNumber: 3,
        column: 1,
        symbolName: 'auth_mod'
      },
      host
    )
    expect(modDefs.map((d) => `${d.relativePath}:${d.line}`)).toEqual(['app/auth.py:1'])

    // 4. `#` and `\` inside ordinary Python string literals in `__init__.py` must not fabricate an import.
    const submoduleDefs = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/app/use_pkg.py',
        relativePath: 'app/use_pkg.py',
        languageId: 'python',
        sourceText: ['from .pkg import refund', 'refund'].join('\n'),
        lineText: 'refund',
        lineNumber: 2,
        column: 1,
        symbolName: 'refund'
      },
      host
    )
    expect(submoduleDefs.map((d) => `${d.relativePath}:${d.line}`)).toEqual(['app/pkg/refund.py:1'])

    // 5. A `#` comment with `"""` before a docstring in `__init__.py` must not hide a real re-export.
    const reexportDefs = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/app/use_reexp.py',
        relativePath: 'app/use_reexp.py',
        languageId: 'python',
        sourceText: ['from .reexp import refund', 'refund()'].join('\n'),
        lineText: 'refund()',
        lineNumber: 2,
        column: 1,
        symbolName: 'refund'
      },
      host
    )
    expect(reexportDefs.map((d) => `${d.relativePath}:${d.line}`)).toEqual(['app/billing.py:4'])

    expect(searchFiles).not.toHaveBeenCalled()
  })
})
