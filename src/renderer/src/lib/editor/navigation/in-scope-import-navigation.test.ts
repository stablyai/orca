import { describe, expect, it } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost,
  type ResolveDefinitionRequest
} from './symbol-definition-resolver'
import { listDirOf } from './navigation-host.test-fixture'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

const FILES: Record<string, string> = {
  '/repo/src/old.ts': 'export function pay() {}\n',
  '/repo/src/live.ts': 'export function pay() {}\nexport default function fallbackPay() {}\n',
  '/repo/src/tools.ts': "// tools\nimport { pay } from './live'\nexport const tool = pay\n",
  '/repo/app/old.py': 'def charge(amount):\n    return amount\n',
  '/repo/app/live.py': 'def charge(amount):\n    return amount\n',
  '/repo/app/utils.py': 'import os\n',
  '/repo/app/sub/__init__.py': '',
  '/repo/app/sub/helper.py': 'def run():\n    return 1\n',
  '/repo/app/pkg/__init__.py': 'def helper():\n    return 2\n',
  '/repo/app/pkg/helper.py': 'def run():\n    return 3\n',
  '/repo/app/reexport/__init__.py': 'from .tool import tool\n',
  '/repo/app/reexport/tool.py': 'import os\n\n\ndef tool():\n    return os.sep\n',
  '/repo/app/absreexport/__init__.py':
    '"""Widgets."""\nfrom app.absreexport.widget import widget\n',
  '/repo/app/absreexport/widget.py': 'import os\n\n\ndef widget():\n    return os.sep\n',
  '/repo/app/star/__init__.py': 'from .impl import *\n',
  '/repo/app/star/impl.py': '\n\ndef gadget():\n    return 1\n',
  '/repo/app/star/gadget.py': 'VALUE = 1\n',
  '/repo/app/lazy/__init__.py': 'from . import worker\n',
  '/repo/app/lazy/worker.py': 'def run():\n    return 1\n',
  '/repo/app/__init__.py': 'def load():\n    from .impl import settings\n',
  '/repo/app/impl.py': 'settings = {}\n',
  '/repo/app/settings.py': '# Settings submodule\n\nsettings = {}\nDEBUG = False\n',
  '/repo/widget.py': 'VALUE = 1\n',
  '/repo/widget/__init__.py': 'VALUE = 2\n',
  '/repo/other/__init__.py': 'from .impl import config\n',
  '/repo/other/impl.py': '# Package export\n\ndef config():\n    return True\n',
  '/repo/other/config.py': 'ALTERNATIVE = True\n',
  '/repo/scoped/__init__.py': 'VALUE = 1\n',
  '/repo/src/scoped/nested.py': 'VALUE = 2\n',
  '/repo/starpkg/__init__.py': 'from .impl import *\n',
  '/repo/starpkg/impl.py': 'def other():\n    return 1\n',
  '/repo/starpkg/sub.py': 'VALUE = 1\n',
  '/repo/selfpkg/__init__.py': 'from selfpkg import name\n',
  '/repo/selfpkg/name.py': 'VALUE = 1\n'
}

const host: DefinitionSearchHost = {
  searchFiles: async ({ query }) => {
    const files = Object.entries(FILES)
      .filter(([, content]) => new RegExp(`\\b${query}\\b`).test(content))
      .map(([filePath, content]) => ({
        filePath,
        relativePath: filePath.slice('/repo/'.length),
        matches: content.split('\n').flatMap((lineContent, idx) => {
          const column = lineContent.indexOf(query)
          return column === -1
            ? []
            : [{ line: idx + 1, column: column + 1, matchLength: query.length, lineContent }]
        })
      }))
    return { files, totalMatches: files.length, truncated: false }
  },
  pathsExist: async (paths) => paths.map((p) => p in FILES),
  readFile: async (p) => (p in FILES ? { content: FILES[p] } : null),
  listDir: listDirOf(FILES)
}

/** Builds a request for the last `symbol` of 1-based `line`, with fresh resolver caches. */
function requestAt(
  relativePath: string,
  lines: string[],
  line: number,
  symbol: string
): ResolveDefinitionRequest {
  clearDefinitionResolutionCache()
  const lineText = lines[line - 1]
  return {
    worktreePath: '/repo',
    filePath: `/repo/${relativePath}`,
    relativePath,
    languageId: relativePath.endsWith('.py') ? 'python' : 'typescript',
    sourceText: lines.join('\n'),
    lineText,
    lineNumber: line,
    column: lineText.lastIndexOf(symbol) + 2,
    symbolName: symbol
  }
}

/** Resolves F12 on the last `symbol` of 1-based `line` and returns `relativePath:line` targets. */
async function resolveAt(...args: Parameters<typeof requestAt>): Promise<string[]> {
  const results = await resolveSymbolDefinitions(requestAt(...args), host)
  return results.map((r) => `${r.relativePath}:${r.line}`)
}

/** Resolves the hover preview on the last `symbol` of 1-based `line`. */
function hoverAt(
  ...args: Parameters<typeof requestAt>
): ReturnType<typeof resolveSymbolHoverPreview> {
  const request = requestAt(...args)
  return resolveSymbolHoverPreview(request, host, () => request.languageId)
}

describe('TS/JS import bindings come from the syntax tree', () => {
  const commentedImport = [
    '/*',
    "import { pay } from './old'",
    '*/',
    "import { pay } from './live'",
    'function outer() {',
    '  const pay = 1',
    '  return pay',
    '}',
    'pay(12)'
  ]

  it('skips an import inside a block comment', async () => {
    expect(await resolveAt('src/main.ts', commentedImport, 9, 'pay')).toEqual(['src/live.ts:1'])
  })

  it('lets a function-local binding win inside its own function', async () => {
    expect(await resolveAt('src/main.ts', commentedImport, 7, 'pay')).toEqual(['src/main.ts:6'])
  })

  it('skips an import inside a template literal', async () => {
    const lines = [
      'const fixture = `',
      "import { pay as bill } from './old'",
      '`',
      "import { pay as bill } from './live'",
      'bill(12)'
    ]
    expect(await resolveAt('src/main.ts', lines, 5, 'bill')).toEqual(['src/live.ts:1'])
  })

  it('still resolves an import below a syntax error while editing', async () => {
    const lines = ['const pending = (', "import { pay as bill } from './live'", 'bill(12)']
    expect(await resolveAt('src/main.ts', lines, 3, 'bill')).toEqual(['src/live.ts:1'])
  })

  it('keeps a same-file method ahead of a same-named import for member access', async () => {
    const lines = [
      "import { pay } from './live'",
      'function make() {',
      '  return { pay() {} }',
      '}',
      'make().pay()'
    ]
    expect(await resolveAt('src/main.ts', lines, 5, 'pay')).toEqual(['src/main.ts:3'])
  })

  it('resolves a namespace import binding to the module', async () => {
    const lines = ["import * as live from './live'", 'live.pay()']
    expect(await resolveAt('src/main.ts', lines, 2, 'live')).toEqual(['src/live.ts:1'])
    expect(await resolveAt('src/main.ts', lines, 1, 'live')).toEqual(['src/live.ts:1'])
  })

  it('resolves a type-only namespace import binding to the module', async () => {
    const lines = ["import type * as LiveTypes from './live'", 'type Fn = typeof LiveTypes.pay']
    expect(await resolveAt('src/main.ts', lines, 2, 'LiveTypes')).toEqual(['src/live.ts:1'])
  })

  it('resolves both bindings of a default+namespace import', async () => {
    const lines = ["import fallback, * as live from './live'", 'fallback()', 'live.pay()']
    expect(await resolveAt('src/main.ts', lines, 2, 'fallback')).toEqual(['src/live.ts:2'])
    expect(await resolveAt('src/main.ts', lines, 3, 'live')).toEqual(['src/live.ts:1'])
  })

  it('shows no hover signature for a namespace import whose module starts with an import', async () => {
    const lines = ["import * as tools from './tools'", 'tools.tool()']
    expect(await resolveAt('src/main.ts', lines, 2, 'tools')).toEqual(['src/tools.ts:1'])
    expect(await hoverAt('src/main.ts', lines, 2, 'tools')).toBeNull()
  })
})

describe('Python import bindings come from the syntax tree', () => {
  const aliasImport = ['from .live import charge as bill', 'bill(12)']

  it('resolves a relative aliased import', async () => {
    expect(await resolveAt('app/main.py', aliasImport, 2, 'bill')).toEqual(['app/live.py:1'])
  })

  it('skips an import inside a docstring', async () => {
    const lines = ['"""', '    from .old import charge as bill', '"""', ...aliasImport]
    expect(await resolveAt('app/main.py', lines, 5, 'bill')).toEqual(['app/live.py:1'])
  })

  it('sees an import between strings that contain triple quotes', async () => {
    const lines = ['Q = \'"""\'', aliasImport[0], 'R = \'"""\'', aliasImport[1]]
    expect(await resolveAt('app/main.py', lines, 4, 'bill')).toEqual(['app/live.py:1'])
  })

  it('skips docstring imports while a syntax error hides the tree', async () => {
    const lines = [
      '"""',
      '    from .old import charge',
      '    from app.old import charge',
      '"""',
      'from app.live import charge',
      'def broken(:',
      'charge(12)'
    ]
    expect(await resolveAt('app/main.py', lines, 7, 'charge')).toEqual(['app/live.py:1'])
  })

  const nestedDefinition = [
    'from app.live import charge',
    'def outer():',
    '    def charge(local):',
    '        return local',
    '    return charge(1)',
    'charge(12)'
  ]

  it('follows the import at module level over a def nested in another function', async () => {
    expect(await resolveAt('app/main.py', nestedDefinition, 6, 'charge')).toEqual(['app/live.py:1'])
  })

  it('lets the nested def win inside its enclosing function', async () => {
    expect(await resolveAt('app/main.py', nestedDefinition, 5, 'charge')).toEqual(['app/main.py:3'])
  })

  it('shows no hover signature for a submodule imported from its package', async () => {
    const lines = ['from app import utils', 'utils.run()']
    expect(await resolveAt('app/main.py', lines, 2, 'utils')).toEqual(['app/utils.py:1'])
    expect(await hoverAt('app/main.py', lines, 2, 'utils')).toBeNull()
  })

  it.each([
    ['from app import settings as cfg', 'cfg.DEBUG', 'cfg', 'app/settings.py:1'],
    ['import widget', 'widget.VALUE', 'widget', 'widget/__init__.py:1'],
    ['from other import config as cfg', 'cfg()', 'cfg', 'other/impl.py:3'],
    ['from starpkg import sub', 'sub.VALUE', 'sub', 'starpkg/sub.py:1'],
    ['from selfpkg import name', 'name.VALUE', 'name', 'selfpkg/name.py:1']
  ])('resolves Python absolute import binding: %s', async (statement, usage, name, target) => {
    expect(await resolveAt('main.py', [statement, usage], 2, name)).toEqual([target])
  })

  it.each([
    ['from app.pkg import helper', 'helper()', 'helper', 'app/pkg/__init__.py:1'],
    ['from app import utils', 'utils.run()', 'utils', 'app/utils.py:1'],
    ['from selfpkg import name', 'name.VALUE', 'name', 'selfpkg/name.py:1']
  ])(
    'passive hover resolves `%s` with one exists batch and at most one read',
    async (statement, usage, name, target) => {
      let existsBatches = 0
      let reads = 0
      const countingHost: DefinitionSearchHost = {
        ...host,
        pathsExist: (paths) => {
          existsBatches += 1
          return host.pathsExist(paths)
        },
        readFile: (filePath) => {
          reads += 1
          return host.readFile(filePath)
        }
      }
      const request = { ...requestAt('main.py', [statement, usage], 2, name), passive: true }
      const results = await resolveSymbolDefinitions(request, countingHost)
      expect(results.map((r) => `${r.relativePath}:${r.line}`)).toEqual([target])
      expect(existsBatches).toBe(1)
      expect(reads).toBeLessThanOrEqual(1)
    }
  )

  it('does not take a case-insensitive alias of a Python submodule for the submodule', async () => {
    const files: Record<string, string> = {
      '/repo/casepkg/__init__.py': '',
      '/repo/casepkg/Sub.py': 'VALUE = 1\n',
      '/repo/casepkg/Inner/__init__.py': 'VALUE = 2\n'
    }
    const onDisk = (p: string): string | undefined =>
      Object.keys(files).find((filePath) => filePath.toLowerCase() === p.toLowerCase())
    const caseInsensitiveHost: DefinitionSearchHost = {
      searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
      pathsExist: async (paths) => paths.map((p) => onDisk(p) !== undefined),
      readFile: async (p) => {
        const filePath = onDisk(p)
        return filePath ? { content: files[filePath] } : null
      },
      listDir: listDirOf(files)
    }
    const resolveOnCaseInsensitiveHost = async (statement: string, name: string) => {
      const request = requestAt('main.py', [statement, `${name}.VALUE`], 2, name)
      const results = await resolveSymbolDefinitions(request, caseInsensitiveHost)
      return results.map((r) => `${r.relativePath}:${r.line}`)
    }
    expect(await resolveOnCaseInsensitiveHost('from casepkg import sub', 'sub')).toEqual([])
    expect(await resolveOnCaseInsensitiveHost('from casepkg import inner', 'inner')).toEqual([])
    expect(await resolveOnCaseInsensitiveHost('from casepkg import Sub', 'Sub')).toEqual([
      'casepkg/Sub.py:1'
    ])
  })

  it('selects a Python submodule when the package __init__.py is too large to parse', async () => {
    const files: Record<string, string> = {
      '/repo/bigpkg/__init__.py': `VALUE = 1\n${'# padding\n'.repeat(MAX_PARSE_BYTES / 10)}`,
      '/repo/bigpkg/sub.py': 'VALUE = 2\n'
    }
    const largeInitHost: DefinitionSearchHost = {
      searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
      pathsExist: async (paths) => paths.map((p) => p in files),
      readFile: async (p) => (p in files ? { content: files[p] } : null),
      listDir: listDirOf(files)
    }
    const request = requestAt('main.py', ['from bigpkg import sub', 'sub.VALUE'], 2, 'sub')
    const results = await resolveSymbolDefinitions(request, largeInitHost)
    expect(results.map((r) => `${r.relativePath}:${r.line}`)).toEqual(['bigpkg/sub.py:1'])
  })

  it('does not resolve a child module outside the imported package base', async () => {
    expect(
      await resolveAt('main.py', ['from scoped import nested', 'nested.VALUE'], 2, 'nested')
    ).toEqual([])
  })

  it('resolves relative submodule imports (`from . import`, `from .. import`)', async () => {
    expect(
      await resolveAt('app/main.py', ['from . import live', 'live.charge(1)'], 2, 'live')
    ).toEqual(['app/live.py:1'])
    expect(
      await resolveAt(
        'app/main.py',
        ['from . import live as billing', 'billing.charge(1)'],
        2,
        'billing'
      )
    ).toEqual(['app/live.py:1'])
    expect(
      await resolveAt('app/sub/worker.py', ['from .. import live', 'live.charge(1)'], 2, 'live')
    ).toEqual(['app/live.py:1'])
    expect(
      await resolveAt('app/main.py', ['from .sub import helper', 'helper.run()'], 2, 'helper')
    ).toEqual(['app/sub/helper.py:1'])
    // A symbol defined directly in `__init__.py` keeps precedence over a same-named submodule.
    expect(
      await resolveAt('app/main.py', ['from .pkg import helper', 'helper()'], 2, 'helper')
    ).toEqual(['app/pkg/__init__.py:1'])
  })

  it('lets a name `__init__.py` re-exports fall through to its def line, not the submodule', async () => {
    expect(
      await resolveAt('app/main.py', ['from .reexport import tool', 'tool()'], 2, 'tool')
    ).toEqual(['app/reexport/tool.py:4'])
  })

  it('lets a name `__init__.py` imports absolutely fall through to its def line', async () => {
    expect(
      await resolveAt('app/main.py', ['from .absreexport import widget', 'widget()'], 2, 'widget')
    ).toEqual(['app/absreexport/widget.py:4'])
  })

  it('lets a name `__init__.py` star-imports fall through to its def line', async () => {
    expect(
      await resolveAt('app/main.py', ['from .star import gadget', 'gadget()'], 2, 'gadget')
    ).toEqual(['app/star/impl.py:3'])
  })

  it('still resolves a submodule `__init__.py` binds with `from . import`', async () => {
    expect(
      await resolveAt('app/main.py', ['from .lazy import worker', 'worker.run()'], 2, 'worker')
    ).toEqual(['app/lazy/worker.py:1'])
  })
})
