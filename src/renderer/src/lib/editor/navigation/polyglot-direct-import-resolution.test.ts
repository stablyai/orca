import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearComposerPsr4Cache } from './language-import-resolvers'
import { findLocalSymbolImport } from './import-path-resolver'
import { pythonPackageImportsName } from './language-import-match'
import { clearJavaSiblingDirCache } from './package-sibling-resolver'
import {
  findCppLocalSymbolCandidates,
  findJavaLocalSymbolImport,
  findPythonAbsoluteSymbolImport
} from './polyglot-import-resolvers'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'

describe('Python, JavaScript, Java, and C/C++ direct import & sibling resolution (zero ripgrep)', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearComposerPsr4Cache()
    clearJavaSiblingDirCache()
  })

  it.each([
    ['receipt.py', '.'],
    ['sub/receipt.py', '..']
  ])(
    'prefers the workspace root package binding to a sibling module from %s',
    async (relativePath, dots) => {
      const files: Record<string, string> = {
        '/repo/__init__.py':
          'DEFAULT_RATE = 0.1\n\ndef discount(total): return total * DEFAULT_RATE',
        '/repo/discount.py': 'REDUCED_RATE = 0.15'
      }
      const resolve = (moduleFile = 'discount.py') =>
        resolveSymbolDefinitions(
          {
            worktreePath: '/repo',
            filePath: `/repo/${relativePath}`,
            relativePath,
            languageId: 'python',
            sourceText: `from ${dots} import discount\ndiscount(160)`,
            lineText: 'discount(160)',
            lineNumber: 2,
            column: 1,
            symbolName: 'discount',
            disableWorkspaceSearch: true
          },
          {
            listDir: async () => [{ name: moduleFile, isDirectory: false }],
            pathsExist: async (paths) => paths.map((path) => path in files),
            readFile: async (path) => (files[path] ? { content: files[path] } : null),
            searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false })
          }
        )
      expect(await resolve()).toMatchObject([{ relativePath: '__init__.py', line: 3 }])

      // Nested definitions do not bind a package attribute.
      for (const scope of ['def helper():', 'class Coupon:']) {
        clearDefinitionResolutionCache()
        files['/repo/__init__.py'] = `${scope}\n    def discount(total): return total`
        expect(await resolve()).toMatchObject([{ relativePath: 'discount.py', line: 1 }])
      }

      clearDefinitionResolutionCache()
      files['/repo/__init__.py'] = 'def helper():\n    from .legacy import discount'
      expect(await resolve()).toMatchObject([{ relativePath: 'discount.py', line: 1 }])

      // A case-insensitive stat can still see discount.py when only Discount.py exists.
      clearDefinitionResolutionCache()
      expect(await resolve('Discount.py')).toEqual([])

      // A stub alone must not shadow the real source module.
      clearDefinitionResolutionCache()
      delete files['/repo/__init__.py']
      files['/repo/__init__.pyi'] = 'def discount(total: float) -> float: ...'
      expect(await resolve()).toMatchObject([{ relativePath: 'discount.py', line: 1 }])
    }
  )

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

    // Comment markers inside string/raw-string literals must not swallow later `#include` directives.
    const withCommentLikeStrings = findCppLocalSymbolCandidates(
      [
        'const char* open = "/*";',
        '#include "net/codec.hpp"',
        'const char* close = "*/";',
        'const char* raw = R"delim(/*)delim";',
        '#include "net/frame.hpp"',
        'const char* rawEnd = "*/";',
        '/* note */ #include "net/wire.hpp"',
        '/* #include "net/ignored-block.hpp" */',
        '// #include "net/ignored-line.hpp"'
      ].join('\n'),
      'src/app.cpp',
      'decodeFrame'
    )
    expect(withCommentLikeStrings?.candidates).toEqual(
      expect.arrayContaining([
        'include/net/codec.hpp',
        'include/net/frame.hpp',
        'include/net/wire.hpp'
      ])
    )
    expect(
      withCommentLikeStrings?.candidates.some(
        (c) => c.includes('ignored-block') || c.includes('ignored-line')
      )
    ).toBe(false)

    // Raw-string bodies must not emit fake `#include` directives (even enough to exhaust MAX_CPP_INCLUDES),
    // and multi-character constants containing `"` must not swallow comment openers.
    const rawStringAndMultiChar = findCppLocalSymbolCandidates(
      [
        'const char* text = R"tag(/*',
        ...Array.from({ length: 16 }, () => '#include "net/ignored-raw.hpp"'),
        '*/)tag";',
        "int c = 'a\"'; /* comment",
        '#include "net/ignored-after-multichar.hpp"',
        '*/',
        "int n = 1'000'000; /*",
        '#include "net/ignored-after-digit-sep.hpp"',
        '*/',
        "int m = 0xAB'CD; /*",
        '#include "net/ignored-after-hex-sep.hpp"',
        '*/',
        "int f() { return'\"'; } /*",
        '#include "net/ignored-after-keyword.hpp"',
        '*/',
        '#include "net/real.hpp"'
      ].join('\n'),
      'src/app.cpp',
      'decodeFrame'
    )
    expect(rawStringAndMultiChar?.candidates).toContain('include/net/real.hpp')
    expect(rawStringAndMultiChar?.candidates.some((c) => c.includes('ignored'))).toBe(false)
  })

  it('resolves Java static imports of nested class members and doubly-nested wildcard imports without ripgrep', async () => {
    const files: Record<string, string> = {
      '/repo/src/main/java/com/acme/Order.java': [
        'package com.acme;',
        '',
        'public class Order {',
        '  public static final class Defaults {',
        '    /** Default request timeout in milliseconds. */',
        '    public static int defaultTimeout() {',
        '      return 5000;',
        '    }',
        '  }',
        '}',
        ''
      ].join('\n'),
      '/repo/src/main/java/com/acme/Retry.java': [
        'package com.acme;',
        '',
        'public class Retry {',
        '  public static final class Limits {',
        '    public static final int MAX_RETRIES = 3;',
        '  }',
        '}',
        ''
      ].join('\n'),
      '/repo/src/main/java/com/acme/Outer.java': [
        'package com.acme;',
        '',
        'public class Outer {',
        '  public static final class Mid {',
        '    public enum Leaf { FAST, SLOW }',
        '  }',
        '}',
        ''
      ].join('\n'),
      '/repo/src/main/java/app/Service.java': [
        'package app;',
        'import static com.acme.Order.Defaults.defaultTimeout;',
        'import static com.acme.Retry.Limits.*;',
        'import com.acme.Outer.Mid.*;',
        'public class Service {',
        '  int run() { Leaf leaf = Leaf.FAST; return leaf == Leaf.FAST ? defaultTimeout() + MAX_RETRIES : 0; }',
        '}',
        ''
      ].join('\n')
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }
    const serviceText = files['/repo/src/main/java/app/Service.java']
    const runLine =
      '  int run() { Leaf leaf = Leaf.FAST; return leaf == Leaf.FAST ? defaultTimeout() + MAX_RETRIES : 0; }'
    const baseReq = {
      worktreePath: '/repo',
      filePath: '/repo/src/main/java/app/Service.java',
      relativePath: 'src/main/java/app/Service.java',
      languageId: 'java',
      sourceText: serviceText,
      lineText: runLine,
      lineNumber: 6,
      disableWorkspaceSearch: true
    }

    const hover = await resolveSymbolHoverPreview(
      { ...baseReq, column: runLine.indexOf('defaultTimeout') + 1, symbolName: 'defaultTimeout' },
      host,
      () => 'java'
    )
    expect(hover?.locationLabel).toBe('src/main/java/com/acme/Order.java:6')
    expect(hover?.docComment).toBe('Default request timeout in milliseconds.')

    const staticSingle = await resolveSymbolDefinitions(
      { ...baseReq, column: runLine.indexOf('defaultTimeout') + 1, symbolName: 'defaultTimeout' },
      host
    )
    expect(staticSingle.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'src/main/java/com/acme/Order.java:6'
    ])

    const staticWildcard = await resolveSymbolDefinitions(
      { ...baseReq, column: runLine.indexOf('MAX_RETRIES') + 1, symbolName: 'MAX_RETRIES' },
      host
    )
    expect(staticWildcard.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'src/main/java/com/acme/Retry.java:5'
    ])

    const nestedTypeWildcard = await resolveSymbolDefinitions(
      { ...baseReq, column: runLine.indexOf('Leaf') + 1, symbolName: 'Leaf' },
      host
    )
    expect(nestedTypeWildcard.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'src/main/java/com/acme/Outer.java:5'
    ])
    expect(searchFiles).not.toHaveBeenCalled()

    // Enclosing type candidates must not push primary package candidates out of the shared wildcard budget.
    const manyWildcards = Array.from({ length: 12 }, (_, i) => `import com.acme.p${i}.*;`)
    const wildcardMatch = findJavaLocalSymbolImport(
      ['package app;', ...manyWildcards, ''].join('\n'),
      'src/main/java/app/Service.java',
      'Mode'
    )
    expect(wildcardMatch?.candidates).toContain('src/main/java/com/acme/p11/Mode.java')
  })

  it('follows a renamed relative export only when the package does not rebind it', async () => {
    const implementation = 'def _build(): return 1\n\nclass Other:\n    def _build(self): pass'
    const files: Record<string, string> = {
      '/repo/pkg/__init__.py':
        'from .impl import (_other as other, _build as build)\n\ndef local():\n    build = 42\n    def build(): pass',
      '/repo/pkg/impl.py': implementation,
      '/repo/conditional/__init__.py':
        'from .impl import _build as build\nif outer:\n    if inner:\n        build = 42',
      '/repo/conditional/impl.py': implementation,
      '/repo/deleted/__init__.py': 'from .impl import _build as build\ndel build',
      '/repo/deleted/impl.py': implementation,
      '/repo/updated/__init__.py': 'from .impl import _build as build\nbuild += 1',
      '/repo/updated/impl.py': '_build = 1'
    }
    const resolveIn = (pkg: string) =>
      resolveSymbolDefinitions(
        {
          worktreePath: '/repo',
          filePath: `/repo/${pkg}/caller.py`,
          relativePath: `${pkg}/caller.py`,
          languageId: 'python',
          sourceText: 'from . import build as make\nmake()',
          lineText: 'make()',
          lineNumber: 2,
          column: 1,
          symbolName: 'make',
          disableWorkspaceSearch: true
        },
        {
          pathsExist: async (paths) => paths.map((path) => path in files),
          readFile: async (path) => (files[path] ? { content: files[path] } : null),
          searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false })
        }
      )
    expect(await resolveIn('conditional')).toEqual([])
    expect(await resolveIn('deleted')).toEqual([])
    expect(await resolveIn('updated')).toEqual([])
    expect(await resolveIn('pkg')).toMatchObject([
      { relativePath: 'pkg/impl.py', line: 1, column: 5 }
    ])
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

  it('opens the public CommonJS member even when both files declare the same name', async () => {
    const call = '  return prices.total(items)'
    const resolve = async (content: string, loader = '') => {
      clearDefinitionResolutionCache()
      return resolveSymbolDefinitions(
        {
          worktreePath: '/repo',
          filePath: '/repo/receipt.cjs',
          relativePath: 'receipt.cjs',
          languageId: 'javascript',
          sourceText: `${loader}const prices = require('./prices.cjs')\nfunction total(items) {\n${call}\n}`,
          lineText: call,
          lineNumber: 3,
          column: 17,
          symbolName: 'total',
          disableWorkspaceSearch: true
        },
        {
          pathsExist: async (paths) => paths.map((path) => path === '/repo/prices.cjs'),
          readFile: async () => ({ content }),
          searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false })
        }
      )
    }
    const helper = 'function total(items) { return items.length }'
    const wrapper = `${helper}\nexports.total = items => total(items)`
    expect(await resolve(wrapper)).toMatchObject([
      { relativePath: 'prices.cjs', line: 2, column: 9 }
    ])
    expect(await resolve(`${helper}\nmodule.exports = { total }`)).toMatchObject([
      { relativePath: 'prices.cjs', line: 1, column: 10 }
    ])
    const local = [{ relativePath: 'receipt.cjs', line: 2 }]
    expect(await resolve('module.exports = {}\nexports.total = () => 1')).toMatchObject(local)
    expect(await resolve(wrapper, 'require = () => ({total: () => 1}); ')).toMatchObject(local)
  })

  it('resolves members of unaliased Python dotted imports', async () => {
    const files: Record<string, string> = {
      '/repo/tools/__init__.py': 'def open_report(): pass\n',
      '/repo/tools/formatters.py': 'def render(): pass\n',
      '/repo/other.py': 'def open_report(): pass\n'
    }
    const host: DefinitionSearchHost = {
      listDir: async (dir) =>
        dir === '/repo/tools' ? [{ name: 'formatters.py', isDirectory: false }] : [],
      searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
      readFile: async (filePath) => (files[filePath] ? { content: files[filePath] } : null),
      pathsExist: async (paths) => paths.map((path) => path in files)
    }
    const cases: [string, string, string[], string | undefined][] = [
      [
        'import tools.formatters\n\ndef open_report(): pass\ntools.open_report()',
        'open_report',
        ['tools/__init__.py:1'],
        'tools/__init__.py:1'
      ],
      [
        'import tools.formatters\n\ndef formatters(): pass\ntools.formatters.render()',
        'formatters',
        ['tools/formatters.py:1'],
        undefined
      ],
      [
        'import tools.formatters as fmt\n\ndef open_report(): pass\ntools.open_report()',
        'open_report',
        ['app.py:3'],
        undefined
      ],
      [
        'import tools.formatters\n\ndef open_report(): pass\ndef run(tools): tools.open_report()',
        'open_report',
        ['app.py:3'],
        undefined
      ],
      [
        'import ext.sub\nfrom other import open_report\next.open_report()',
        'open_report',
        [],
        undefined
      ]
    ]
    for (const [sourceText, symbolName, expected, expectedHover] of cases) {
      clearDefinitionResolutionCache()
      const lines = sourceText.split('\n')
      const lineText = lines.at(-1)!
      const request = {
        worktreePath: '/repo',
        filePath: '/repo/app.py',
        relativePath: 'app.py',
        languageId: 'python',
        sourceText,
        lineText,
        lineNumber: lines.length,
        column: lineText.lastIndexOf(symbolName) + 1,
        symbolName
      }
      const targets = await resolveSymbolDefinitions(request, host)
      expect(targets.map((target) => `${target.relativePath}:${target.line}`)).toEqual(expected)
      if (expectedHover) {
        expect(
          (await resolveSymbolHoverPreview(request, host, () => 'python'))?.locationLabel
        ).toBe(expectedHover)
      }
    }
  })
})
