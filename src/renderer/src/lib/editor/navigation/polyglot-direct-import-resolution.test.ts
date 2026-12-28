import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearComposerPsr4Cache } from './language-import-resolvers'
import { findLocalSymbolImport } from './import-path-resolver'
import { pythonPackageImportsName } from './language-import-match'
import { clearJavaSiblingDirCache } from './package-sibling-resolver'
import {
  findCppLocalSymbolCandidates,
  findPythonAbsoluteSymbolImport
} from './polyglot-import-resolvers'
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

  it('reads Python imports past comments and backslash continuations, but not inside strings', () => {
    const commented =
      "import (  # core (v2)\n  legacy,  # TODO(alice): don't use C:\\\n  refund as pay,\n)"
    expect(findPythonAbsoluteSymbolImport(`from app.billing ${commented}`, 'pay')).toMatchObject({
      importedName: 'refund',
      candidates: expect.arrayContaining(['app/billing.py'])
    })
    expect(findLocalSymbolImport(`from .billing ${commented}`, 'pay', 'python')).toEqual({
      specifier: '.billing',
      importedName: 'refund'
    })

    const continued = 'import \\\r\n  legacy, \\\r\n  refund  # v2\r\nrefund()'
    expect(
      findPythonAbsoluteSymbolImport(`from app.billing ${continued}`, 'refund')?.candidates
    ).toContain('app/billing.py')
    expect(findLocalSymbolImport(`from .billing ${continued}`, 'refund', 'python')?.specifier).toBe(
      '.billing'
    )
    expect(
      findPythonAbsoluteSymbolImport('import app.billing as b, \\\n  app.auth as auth', 'auth')
        ?.candidates
    ).toContain('app/auth.py')

    const insideString = 'example = "#\\\nfrom .other import \\\nrefund#"\n'
    expect(findLocalSymbolImport(insideString, 'refund', 'python')).toBeNull()

    const quotesInComment =
      '# comment mentioning """\n"""package docstring"""\nfrom ..billing import refund'
    expect(pythonPackageImportsName(quotesInComment, 'refund', 'app/reexp/__init__.py')).toBe(true)
  })

  it('resolves Python relative imports through re-exports, star imports, and CPython submodule rules', async () => {
    const files: Record<string, string> = {
      '/repo/app.py': 'from pkg import render\nrender()\n',
      '/repo/pkg/__init__.py': 'from .impl import _build as build\nfrom .sub import render\n',
      '/repo/pkg/impl.py': 'def _build():\n    return 1\n',
      '/repo/pkg/helper.py': 'VALUE = 1\n',
      '/repo/pkg/api.py': 'from .impl import _build as public\nfrom . import helper\n',
      '/repo/pkg/caller.py':
        'from . import build\nfrom . import build as make\nfrom .api import public, helper\nbuild()\nmake()\npublic()\nhelper\n',
      '/repo/pkg/sub/__init__.py': 'from .impl import _render as render\n',
      '/repo/pkg/sub/nested.py': 'from .. import build\nbuild()\n',
      '/repo/pkg/sub/impl.py': 'def _render():\n    return 2\n',
      '/repo/pkg/sub/render.py': 'VALUE = "submodule"\n',
      '/repo/pkg2/__init__.py': 'from .helpers import *\n',
      '/repo/pkg2/helpers.py': 'def other():\n    return 1\n',
      '/repo/pkg2/sub.py': 'VALUE = "sub"\n',
      '/repo/pkg2/caller.py': 'from . import sub\nsub\n',
      '/repo/pkg3/__init__.py': 'from .helpers import *\n',
      '/repo/pkg3/helpers.py': 'def gadget():\n    return 1\n',
      '/repo/pkg3/gadget.py': 'VALUE = "submodule"\n',
      '/repo/pkg3/caller.py': 'from . import gadget\ngadget()\n',
      '/repo/pkg4/__init__.py': 'def lazy():\n    from .other import sub\n    return sub\n',
      '/repo/pkg4/other.py': 'def sub():\n    return 1\n',
      '/repo/pkg4/sub.py': 'VALUE = "sub"\n',
      '/repo/pkg4/caller.py': 'from . import sub\nsub\n',
      '/repo/pkg5/__init__.py': '',
      '/repo/pkg5/sub.py': 'VALUE = "sub"\n',
      '/repo/pkg5/caller.py': 'from . import Sub\nSub\n',
      '/repo/pkg6.py': 'def sub():\n    return 1\n',
      '/repo/pkg6/sub.py': 'VALUE = "sub"\n',
      '/repo/pkg6/caller.py': 'from . import sub\nsub\n'
    }
    const lowerMap = new Map(Object.keys(files).map((p) => [p.toLowerCase(), p]))
    const host: DefinitionSearchHost = {
      searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
      readFile: async (p) => {
        const key = lowerMap.get(p.toLowerCase())
        return key ? { content: files[key] } : null
      },
      // Simulate a case-insensitive filesystem so exact-case checks are exercised.
      pathsExist: async (paths) => paths.map((p) => lowerMap.has(p.toLowerCase())),
      listDir: async (dirPath) => {
        const prefix = `${dirPath}/`
        const seen = new Map<string, boolean>()
        for (const p of Object.keys(files)) {
          if (!p.startsWith(prefix)) {
            continue
          }
          const rest = p.slice(prefix.length)
          const slash = rest.indexOf('/')
          const name = slash === -1 ? rest : rest.slice(0, slash)
          seen.set(name, slash !== -1)
        }
        return Array.from(seen, ([name, isDirectory]) => ({ name, isDirectory }))
      }
    }

    const resolveAt = (relativePath: string, lineNumber: number, symbolName: string) => {
      const sourceText = files[`/repo/${relativePath}`]
      const lineText = sourceText.split('\n')[lineNumber - 1]
      return resolveSymbolDefinitions(
        {
          worktreePath: '/repo',
          filePath: `/repo/${relativePath}`,
          relativePath,
          languageId: 'python',
          sourceText,
          lineText,
          lineNumber,
          column: lineText.indexOf(symbolName) + 1,
          symbolName
        },
        host
      ).then((hits) => hits.map((hit) => `${hit.relativePath}:${hit.line}`))
    }

    const cases: [string, number, string, string[]][] = [
      ['pkg/caller.py', 4, 'build', ['pkg/impl.py:1']],
      ['pkg/caller.py', 5, 'make', ['pkg/impl.py:1']],
      ['pkg/caller.py', 6, 'public', ['pkg/impl.py:1']],
      ['pkg/caller.py', 7, 'helper', ['pkg/helper.py:1']],
      ['pkg/sub/nested.py', 2, 'build', ['pkg/impl.py:1']],
      ['app.py', 2, 'render', ['pkg/sub/impl.py:1']],
      ['pkg2/caller.py', 2, 'sub', ['pkg2/sub.py:1']],
      ['pkg3/caller.py', 2, 'gadget', ['pkg3/helpers.py:1']],
      ['pkg4/caller.py', 2, 'sub', ['pkg4/sub.py:1']],
      ['pkg5/caller.py', 2, 'Sub', []],
      ['pkg6/caller.py', 2, 'sub', ['pkg6/sub.py:1']]
    ]
    const actual: typeof cases = []
    for (const [relativePath, lineNumber, symbolName] of cases) {
      actual.push([
        relativePath,
        lineNumber,
        symbolName,
        await resolveAt(relativePath, lineNumber, symbolName)
      ])
    }
    expect(actual).toEqual(cases)
  })
})
