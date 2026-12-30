import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearComposerPsr4Cache } from './language-import-resolvers'
import { findLocalSymbolImport } from './import-path-resolver'
import {
  findPythonNamedBinding,
  pythonPackageImportsName,
  resolvePythonNamedBinding
} from './language-import-match'
import { clearJavaSiblingDirCache } from './package-sibling-resolver'
import {
  findCppLocalSymbolCandidates,
  findJavaLocalSymbolImport,
  findPythonAbsoluteSymbolImport
} from './polyglot-import-resolvers'
import { clearPythonWorkspaceRootsCache } from './python-workspace-roots'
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
    clearPythonWorkspaceRootsCache()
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

  it('resolves Python absolute imports in nested src, uv workspace namespace packages, non-src roots, and root/src layouts', async () => {
    const files: Record<string, string> = {
      '/repo/pyproject.toml': [
        '[project]',
        'name = "monorepo"',
        'description = """',
        '[tool.uv.workspace]',
        'members = ["ignored/*"]',
        '"""',
        '',
        '[tool.uv.workspace] # active workspace',
        'members = [',
        '  "libs/*-auth", # namespace library',
        "  'libs/flat-kit',",
        '  "services/*",',
        '  "../outside",',
        '  "/etc",',
        '  "C:/abs",',
        '  "packages/**",',
        ']',
        'exclude = ["libs/aaa-legacy-auth"]',
        ''
      ].join('\n'),
      '/outside/src/escaped/mod.py': 'def leak():\n    return 0\n',
      '/etc/src/sysmod/mod.py': 'def leak():\n    return 0\n',
      '/repo/packages/deep/nested/src/deepkg/mod.py': 'def deep():\n    return 0\n',
      '/repo/app/billing.py': 'def charge_root():\n    return 1\n',
      '/repo/src/toppkg/calc.py': 'def calc_total():\n    return 2\n',
      '/repo/libs/aaa-legacy-auth/src/acme/auth/models.py': 'class Token:\n    legacy = True\n',
      '/repo/libs/acme-auth/src/acme/auth/__init__.py': '',
      '/repo/libs/acme-auth/src/acme/auth/models.py': [
        'class Token:',
        '    """Signed session token."""',
        '    pass',
        ''
      ].join('\n'),
      '/repo/libs/flat-kit/flatkit/__init__.py': '',
      '/repo/libs/flat-kit/flatkit/flags.py': 'def is_enabled():\n    return True\n',
      '/repo/services/billing/src/billing/app/__init__.py':
        'from acme.auth.models import *\nfrom billing.app import users\n',
      '/repo/services/billing/src/billing/app/users.py': 'class User:\n    pass\n',
      '/repo/services/billing/src/billing/app/handlers/session.py': [
        'from acme import auth',
        'from acme.auth import models',
        'from acme.auth.models import Token',
        'from billing.app import Token as ReexportedToken, users',
        'from billing.app.users import User',
        'from flatkit.flags import is_enabled',
        'from app.billing import charge_root',
        'from toppkg.calc import calc_total',
        'from escaped.mod import leak as escaped_leak',
        'from sysmod.mod import leak as sys_leak',
        'from deepkg.mod import deep as deep_fn',
        'import acme.auth.models as auth_models',
        'auth; models; Token; ReexportedToken; users; User; is_enabled; charge_root; calc_total; escaped_leak; sys_leak; deep_fn; auth_models.Token',
        ''
      ].join('\n'),
      '/repo/services/billing/tests/test_session.py': [
        'from billing.app.users import User',
        'User()',
        ''
      ].join('\n'),
      '/repo/backend/python/app/myapp/__init__.py': '',
      '/repo/backend/python/app/myapp/utils/__init__.py': '',
      '/repo/backend/python/app/myapp/utils/parsing.py': 'def parse_doc():\n    return {}\n',
      '/repo/backend/python/app/myapp/handlers/view.py': [
        'from myapp.utils.parsing import parse_doc',
        'parse_doc()',
        ''
      ].join('\n'),
      '/repo/backend/python/app/tests/test_parsing.py': [
        'from myapp.utils.parsing import parse_doc',
        'parse_doc()',
        ''
      ].join('\n')
    }
    const listDir = createVirtualListDir(files)
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir
    }
    const resolveIn = (relativePath: string, lineNumber: number, symbolName: string) => {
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
          symbolName,
          disableWorkspaceSearch: true
        },
        host
      )
    }

    const sessionPath = 'services/billing/src/billing/app/handlers/session.py'
    // Root and top-level src/ imports resolve without reading pyproject.toml.
    expect(await resolveIn(sessionPath, 13, 'charge_root')).toMatchObject([
      { relativePath: 'app/billing.py', line: 1 }
    ])
    expect(await resolveIn(sessionPath, 13, 'calc_total')).toMatchObject([
      { relativePath: 'src/toppkg/calc.py', line: 1 }
    ])
    // Intra-member nested src/ imports resolve from currentRelativePath without reading pyproject.toml.
    expect(await resolveIn(sessionPath, 13, 'users')).toMatchObject([
      { relativePath: 'services/billing/src/billing/app/users.py', line: 1, isModule: true }
    ])
    expect(await resolveIn(sessionPath, 13, 'User')).toMatchObject([
      { relativePath: 'services/billing/src/billing/app/users.py', line: 1 }
    ])
    expect(await resolveIn('services/billing/tests/test_session.py', 2, 'User')).toMatchObject([
      { relativePath: 'services/billing/src/billing/app/users.py', line: 1 }
    ])
    // Non-src nested Python root resolves directly (both inside package and from sibling tests).
    expect(
      await resolveIn('backend/python/app/myapp/handlers/view.py', 2, 'parse_doc')
    ).toMatchObject([{ relativePath: 'backend/python/app/myapp/utils/parsing.py', line: 1 }])
    expect(
      await resolveIn('backend/python/app/tests/test_parsing.py', 2, 'parse_doc')
    ).toMatchObject([{ relativePath: 'backend/python/app/myapp/utils/parsing.py', line: 1 }])

    // Cross-member uv workspace imports resolve PEP 420 namespace modules, symbols, star re-exports, and flat layouts (respecting exclude).
    expect(await resolveIn(sessionPath, 13, 'models')).toMatchObject([
      { relativePath: 'libs/acme-auth/src/acme/auth/models.py', line: 1, isModule: true }
    ])
    expect(await resolveIn(sessionPath, 13, 'Token')).toMatchObject([
      { relativePath: 'libs/acme-auth/src/acme/auth/models.py', line: 1 }
    ])
    expect(await resolveIn(sessionPath, 13, 'auth')).toMatchObject([
      { relativePath: 'libs/acme-auth/src/acme/auth/__init__.py', line: 1, isModule: true }
    ])
    expect(await resolveIn(sessionPath, 13, 'ReexportedToken')).toMatchObject([
      { relativePath: 'libs/acme-auth/src/acme/auth/models.py', line: 1 }
    ])
    expect(await resolveIn(sessionPath, 13, 'is_enabled')).toMatchObject([
      { relativePath: 'libs/flat-kit/flatkit/flags.py', line: 1 }
    ])
    expect(await resolveIn(sessionPath, 13, 'auth_models')).toMatchObject([
      { relativePath: 'libs/acme-auth/src/acme/auth/models.py', line: 1, isModule: true }
    ])
    // Traversal, absolute, and recursive-glob workspace members are rejected.
    expect(await resolveIn(sessionPath, 13, 'escaped_leak')).toEqual([])
    expect(await resolveIn(sessionPath, 13, 'sys_leak')).toEqual([])
    expect(await resolveIn(sessionPath, 13, 'deep_fn')).toEqual([])

    const usageLine = files[`/repo/${sessionPath}`].split('\n')[12]
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: `/repo/${sessionPath}`,
        relativePath: sessionPath,
        languageId: 'python',
        sourceText: files[`/repo/${sessionPath}`],
        lineText: usageLine,
        lineNumber: 13,
        column: usageLine.indexOf('Token') + 1,
        symbolName: 'Token'
      },
      host,
      () => 'python'
    )
    expect(hover?.locationLabel).toBe('libs/acme-auth/src/acme/auth/models.py:1')
    expect(hover?.docComment).toBe('Signed session token.')

    // Qualified module-member hover still resolves across uv workspace roots.
    const qualifiedHover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: `/repo/${sessionPath}`,
        relativePath: sessionPath,
        languageId: 'python',
        sourceText: files[`/repo/${sessionPath}`],
        lineText: usageLine,
        lineNumber: 13,
        column: usageLine.lastIndexOf('Token') + 1,
        symbolName: 'Token'
      },
      host,
      () => 'python'
    )
    expect(qualifiedHover?.locationLabel).toBe('libs/acme-auth/src/acme/auth/models.py:1')
    expect(qualifiedHover?.docComment).toBe('Signed session token.')

    // Windows worktree/relative paths and backslash TOML member patterns normalize cleanly.
    const winFiles: Record<string, string> = {
      'C:\\repo\\pyproject.toml':
        "[tool.uv.workspace]\nmembers = ['libs\\win-auth', 'C:/abs', '..\\outside']\n",
      'C:\\abs\\src\\absmod\\mod.py': 'def leak():\n    return 0\n',
      'C:\\repo\\libs\\win-auth\\src\\acme\\auth\\models.py': 'class Token:\n    pass\n',
      'C:\\repo\\services\\billing\\src\\billing\\app\\users.py': 'class User:\n    pass\n',
      'C:\\repo\\services\\billing\\src\\billing\\app\\session.py':
        'from billing.app.users import User\nfrom acme.auth.models import Token\nfrom absmod.mod import leak\nUser; Token; leak\n'
    }
    const winHost: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (winFiles[p] ? { content: winFiles[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in winFiles)
    }
    const winSrc = winFiles['C:\\repo\\services\\billing\\src\\billing\\app\\session.py']
    const resolveWin = (column: number, symbolName: string) =>
      resolveSymbolDefinitions(
        {
          worktreePath: 'C:\\repo',
          filePath: 'C:\\repo\\services\\billing\\src\\billing\\app\\session.py',
          relativePath: 'services\\billing\\src\\billing\\app\\session.py',
          languageId: 'python',
          sourceText: winSrc,
          lineText: 'User; Token; leak',
          lineNumber: 4,
          column,
          symbolName,
          disableWorkspaceSearch: true
        },
        winHost
      )
    expect(await resolveWin(1, 'User')).toMatchObject([
      {
        filePath: 'C:\\repo\\services\\billing\\src\\billing\\app\\users.py',
        relativePath: 'services/billing/src/billing/app/users.py',
        line: 1
      }
    ])
    expect(await resolveWin(7, 'Token')).toMatchObject([
      {
        filePath: 'C:\\repo\\libs\\win-auth\\src\\acme\\auth\\models.py',
        relativePath: 'libs/win-auth/src/acme/auth/models.py',
        line: 1
      }
    ])
    expect(await resolveWin(14, 'leak')).toEqual([])
    expect(searchFiles).not.toHaveBeenCalled()
  })

  it('resolves deep-file passive hover via uv workspace fallback when primary slice truncates nested src', async () => {
    const files: Record<string, string> = {
      '/repo/pyproject.toml': '[tool.uv.workspace]\nmembers = ["services/*"]\n',
      '/repo/services/billing/src/billing/__init__.py': '',
      '/repo/services/billing/src/billing/users.py': [
        'class User:',
        '    """Billing account holder."""',
        '    pass',
        ''
      ].join('\n'),
      '/repo/services/billing/tests/unit/deep/test.py': [
        'from billing.users import User',
        'from billing import users',
        'User(); users.User',
        ''
      ].join('\n')
    }
    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir: createVirtualListDir(files)
    }
    const testPath = 'services/billing/tests/unit/deep/test.py'
    const sourceText = files[`/repo/${testPath}`]
    const lineText = 'User(); users.User'
    const symbolHover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: `/repo/${testPath}`,
        relativePath: testPath,
        languageId: 'python',
        sourceText,
        lineText,
        lineNumber: 3,
        column: 1,
        symbolName: 'User'
      },
      host,
      () => 'python'
    )
    expect(symbolHover?.locationLabel).toBe('services/billing/src/billing/users.py:1')
    expect(symbolHover?.docComment).toBe('Billing account holder.')

    const qualifiedHover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: `/repo/${testPath}`,
        relativePath: testPath,
        languageId: 'python',
        sourceText,
        lineText,
        lineNumber: 3,
        column: lineText.lastIndexOf('User') + 1,
        symbolName: 'User'
      },
      host,
      () => 'python'
    )
    expect(qualifiedHover?.locationLabel).toBe('services/billing/src/billing/users.py:1')
    expect(qualifiedHover?.docComment).toBe('Billing account holder.')
  })

  it('treats non-src package self-imports as submodules during qualified passive hover', async () => {
    const initPath = 'backend/python/app/myapp/__init__.py'
    expect(findPythonNamedBinding('from myapp import users', 'users', initPath)).toBe('submodule')
    expect(findPythonNamedBinding('from other import users', 'users', initPath)).toBe('reexport')

    const files: Record<string, string> = {
      '/repo/backend/python/app/myapp/__init__.py': 'from myapp import users\n',
      '/repo/backend/python/app/myapp/users.py': [
        'class User:',
        '    """Non-src app user."""',
        '    pass',
        ''
      ].join('\n'),
      '/repo/backend/python/app/myapp/handlers/view.py': 'from myapp import users\nusers.User\n'
    }
    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir: createVirtualListDir(files)
    }
    const viewPath = 'backend/python/app/myapp/handlers/view.py'
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: `/repo/${viewPath}`,
        relativePath: viewPath,
        languageId: 'python',
        sourceText: files[`/repo/${viewPath}`],
        lineText: 'users.User',
        lineNumber: 2,
        column: 7,
        symbolName: 'User'
      },
      host,
      () => 'python'
    )
    expect(hover?.locationLabel).toBe('backend/python/app/myapp/users.py:1')
    expect(hover?.docComment).toBe('Non-src app user.')
  })

  it('resolves trailing flat-layout uv workspace members and chunks pathsExist batches to <= 128', async () => {
    const files: Record<string, string> = {
      '/repo/pyproject.toml': '[tool.uv.workspace]\nmembers = ["libs/*"]\n',
      '/repo/app.py': [
        'import pkg18.mod as m',
        'from pkg18.mod import Thing',
        'from pkg18 import mod',
        'm; Thing; mod',
        ''
      ].join('\n')
    }
    for (let i = 1; i <= 18; i += 1) {
      const pkg = `pkg${String(i).padStart(2, '0')}`
      files[`/repo/libs/${pkg}/${pkg}/__init__.py`] = ''
    }
    files['/repo/libs/pkg18/pkg18/mod.py'] = 'class Thing:\n    pass\n'

    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => {
        if (paths.length > 128) {
          throw new Error(`pathsExist batch exceeded 128 (${paths.length})`)
        }
        return paths.map((p) => p in files)
      },
      listDir: createVirtualListDir(files)
    }
    const sourceText = files['/repo/app.py']
    const lineText = 'm; Thing; mod'
    const resolveApp = (symbolName: string) =>
      resolveSymbolDefinitions(
        {
          worktreePath: '/repo',
          filePath: '/repo/app.py',
          relativePath: 'app.py',
          languageId: 'python',
          sourceText,
          lineText,
          lineNumber: 4,
          column: lineText.indexOf(symbolName) + 1,
          symbolName,
          disableWorkspaceSearch: true
        },
        host
      )

    expect(await resolveApp('m')).toMatchObject([
      { relativePath: 'libs/pkg18/pkg18/mod.py', line: 1, isModule: true }
    ])
    expect(await resolveApp('Thing')).toMatchObject([
      { relativePath: 'libs/pkg18/pkg18/mod.py', line: 1 }
    ])
    expect(await resolveApp('mod')).toMatchObject([
      { relativePath: 'libs/pkg18/pkg18/mod.py', line: 1, isModule: true }
    ])
  })

  it('fails closed when an earlier pathsExist chunk rejects across >128 workspace candidates', async () => {
    const files: Record<string, string> = {
      '/repo/pyproject.toml': '[tool.uv.workspace]\nmembers = ["libs/*"]\n',
      '/repo/app.py': 'from pkg import target\ntarget()\n'
    }
    for (let i = 1; i <= 18; i += 1) {
      const member = `m${String(i).padStart(2, '0')}`
      files[`/repo/libs/${member}/${member}/__init__.py`] = ''
    }
    files['/repo/libs/m18/pkg/__init__.py'] = 'def target():\n    return 1\n'
    files['/repo/libs/m18/pkg/target.py'] = 'VALUE = 2\n'

    let rejectFirstChunk = true
    let sawFullChunk = false
    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => {
        if (paths.length === 128) {
          sawFullChunk = true
          if (rejectFirstChunk) {
            throw new Error('chunk 1 failed')
          }
        }
        return paths.map((p) => p in files)
      },
      listDir: createVirtualListDir(files)
    }
    const req = createPyReq(files, 'app.py', 'target()', 1, 'target')

    expect(await resolveSymbolDefinitions(req, host)).toEqual([])
    expect(sawFullChunk).toBe(true)

    clearDefinitionResolutionCache()
    rejectFirstChunk = false
    expect(await resolveSymbolDefinitions(req, host)).toMatchObject([
      { relativePath: 'libs/m18/pkg/__init__.py', line: 1 }
    ])
  })

  it('classifies shadowed nested Python self-imports as re-exports and fails closed on probe errors', async () => {
    const files: Record<string, string> = {
      '/repo/myapp/__init__.py': '',
      '/repo/myapp/users.py': 'class User:\n    """Root app user."""\n    pass\n',
      '/repo/backend/python/app/myapp/__init__.py': 'from myapp import users\n',
      '/repo/backend/python/app/myapp/users.py':
        'class User:\n    """Nested app user."""\n    pass\n',
      '/repo/backend/python/app/main.py': 'from .myapp import users\nusers\n',
      '/repo/entry.py': 'from backend.python.app.myapp import users\nusers.User\n'
    }
    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir: createVirtualListDir(files)
    }
    const mainReq = createPyReq(files, 'backend/python/app/main.py', 'users', 1, 'users')
    const entryReq = createPyReq(files, 'entry.py', 'users.User', 1, 'users')
    const hoverReq = createPyReq(files, 'entry.py', 'users.User', 7, 'User')

    expect(await resolveSymbolDefinitions(mainReq, host)).toMatchObject([
      { relativePath: 'myapp/users.py', line: 1, isModule: true }
    ])
    expect(await resolveSymbolDefinitions(entryReq, host)).toMatchObject([
      { relativePath: 'myapp/users.py', line: 1, isModule: true }
    ])
    expect(await resolveSymbolHoverPreview(hoverReq, host, () => 'python')).toBeNull()

    const initPath = 'backend/python/app/myapp/__init__.py'
    expect(
      await resolvePythonNamedBinding('from myapp import users', 'users', initPath, {
        worktreePath: '/repo',
        pathsExist: async () => {
          throw new Error('probe failed')
        }
      })
    ).toBe('reexport')
  })
})

function createPyReq(
  files: Record<string, string>,
  relativePath: string,
  lineText: string,
  column: number,
  symbolName: string
) {
  return {
    worktreePath: '/repo',
    filePath: `/repo/${relativePath}`,
    relativePath,
    languageId: 'python',
    sourceText: files[`/repo/${relativePath}`],
    lineText,
    lineNumber: 2,
    column,
    symbolName,
    disableWorkspaceSearch: true
  }
}

function createVirtualListDir(files: Record<string, string>) {
  return async (dirPath: string) => {
    const prefix = `${dirPath.replace(/\/+$/, '')}/`
    const entries = new Map<string, boolean>()
    for (const filePath of Object.keys(files)) {
      if (!filePath.startsWith(prefix)) {
        continue
      }
      const rest = filePath.slice(prefix.length)
      const slashIdx = rest.indexOf('/')
      entries.set(slashIdx === -1 ? rest : rest.slice(0, slashIdx), slashIdx !== -1)
    }
    return Array.from(entries, ([name, isDirectory]) => ({ name, isDirectory }))
  }
}
