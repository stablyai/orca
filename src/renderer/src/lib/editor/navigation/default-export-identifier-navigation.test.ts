import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost,
  type ResolveDefinitionRequest
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'
import { clearTsconfigPathsCache } from './tsconfig-paths-resolver'

const FILES: Record<string, string> = {
  '/repo/src/button.tsx': [
    '/** Primary action button. */',
    'const Button = (props: { label: string }) => null',
    'export default Button',
    ''
  ].join('\n'),
  '/repo/src/impl.ts': [
    '/** Widget factory. */',
    'export function makeWidget() { return null }',
    ''
  ].join('\n'),
  '/repo/src/aliased-impl.ts': 'export function internalMake() { return null }\n',
  '/repo/src/re-export.ts': [
    "import { makeWidget } from './impl'",
    'export default makeWidget',
    ''
  ].join('\n'),
  '/repo/src/aliased-re-export.ts': [
    "import { internalMake as build } from './aliased-impl'",
    'export default build',
    ''
  ].join('\n'),
  '/repo/src/legacy.js': [
    '/** Legacy entry. */',
    'const legacy = () => 1',
    'export default legacy',
    ''
  ].join('\n'),
  '/repo/src/js-re-export.js': [
    "import { makeWidget } from './impl'",
    'export default makeWidget',
    ''
  ].join('\n'),
  '/repo/src/app.ts': [
    "import Button from './button'",
    "import reexport from './re-export'",
    "import aliased from './aliased-re-export'",
    "import legacy from './legacy'",
    "import jsReexport from './js-re-export'",
    'Button({ label: "go" })',
    'reexport()',
    'aliased()',
    'legacy()',
    'jsReexport()',
    ''
  ].join('\n')
}

const host: DefinitionSearchHost = {
  searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
  readFile: async (path) => (path in FILES ? { content: FILES[path] } : null),
  pathsExist: async (paths) => paths.map((path) => path in FILES)
}

function requestAt(lineNumber: number, symbolName: string): ResolveDefinitionRequest {
  clearDefinitionResolutionCache()
  clearTsconfigPathsCache()
  const lines = FILES['/repo/src/app.ts'].split('\n')
  const lineText = lines[lineNumber - 1]
  return {
    worktreePath: '/repo',
    filePath: '/repo/src/app.ts',
    relativePath: 'src/app.ts',
    languageId: 'typescript',
    sourceText: FILES['/repo/src/app.ts'],
    lineText,
    lineNumber,
    column: 2,
    symbolName,
    disableWorkspaceSearch: true
  }
}

describe('default export written as a binding identifier', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearTsconfigPathsCache()
  })

  it.each([
    {
      name: 'local declaration',
      line: 6,
      symbol: 'Button',
      target: 'src/button.tsx:2',
      docComment: 'Primary action button.'
    },
    {
      name: 'named import re-export',
      line: 7,
      symbol: 'reexport',
      target: 'src/impl.ts:2',
      docComment: 'Widget factory.'
    },
    {
      name: 'aliased import re-export',
      line: 8,
      symbol: 'aliased',
      target: 'src/aliased-impl.ts:1',
      docComment: null
    },
    {
      name: 'JavaScript local declaration',
      line: 9,
      symbol: 'legacy',
      target: 'src/legacy.js:2',
      docComment: 'Legacy entry.'
    },
    {
      name: 'JavaScript named import re-export',
      line: 10,
      symbol: 'jsReexport',
      target: 'src/impl.ts:2',
      docComment: 'Widget factory.'
    }
  ])(
    'resolves $name and hover to the underlying definition',
    async ({ line, symbol, target, docComment }) => {
      const request = requestAt(line, symbol)
      const targets = await resolveSymbolDefinitions(request, host)
      expect(targets.map((hit) => `${hit.relativePath}:${hit.line}`)).toEqual([target])

      const hover = await resolveSymbolHoverPreview(request, host, () => 'typescript')
      expect(hover?.locationLabel).toBe(target)
      expect(hover?.docComment).toBe(docComment)
    }
  )

  const resolveDefault = async (moduleFiles: Record<string, string>) => {
    const sourceText = "import entry from './entry'\nentry()\n"
    const files: Record<string, string> = { '/repo/src/main.ts': sourceText }
    for (const [name, content] of Object.entries(moduleFiles)) {
      files[`/repo/src/${name}`] = content
    }
    const moduleHost: DefinitionSearchHost = {
      ...host,
      readFile: async (path) => (path in files ? { content: files[path] } : null),
      pathsExist: async (paths) => paths.map((path) => path in files)
    }
    const request: ResolveDefinitionRequest = {
      ...requestAt(1, 'entry'),
      filePath: '/repo/src/main.ts',
      relativePath: 'src/main.ts',
      sourceText,
      lineText: 'entry()',
      lineNumber: 2
    }
    const targets = await resolveSymbolDefinitions(request, moduleHost)
    const hover = await resolveSymbolHoverPreview(request, moduleHost, () => 'typescript')
    return {
      targets: targets.map((hit) => `${hit.relativePath}:${hit.line}`),
      hover: hover?.signature ?? null
    }
  }

  it.each(['./missing', 'some-package'])(
    'keeps the export line when the import from %s does not resolve',
    async (specifier) => {
      const entry = `import Entry from '${specifier}'\nexport default Entry\n`
      expect(await resolveDefault({ 'entry.ts': entry })).toEqual({
        targets: ['src/entry.ts:2'],
        hover: 'export default Entry'
      })
    }
  )

  it('keeps the export line past the re-export hop limit', async () => {
    const reexport = (specifier: string) => `import X from '${specifier}'\nexport default X\n`
    const { targets } = await resolveDefault({
      'entry.ts': reexport('./one'),
      'one.ts': reexport('./two'),
      'two.ts': reexport('./three'),
      'three.ts': 'export default function X() {}\n'
    })
    expect(targets).toEqual(['src/two.ts:2'])
  })

  it('follows a namespace import and keeps its export line on hover', async () => {
    const files = {
      'entry.ts': "import * as api from './api'\nexport default api\n",
      'api.ts': 'export const one = 1\n'
    }
    expect(await resolveDefault(files)).toEqual({
      targets: ['src/api.ts:1'],
      hover: 'export default api'
    })
  })

  it('ignores same-named locals, members and block bindings', async () => {
    const entry = [
      'function setup() { const Entry = 1; return Entry }',
      'const table = { Entry() {} }',
      'class Shelf { Entry() {} }',
      '{ const Entry = 2 }',
      'const { Entry } = createEntries()',
      'export default Entry',
      ''
    ].join('\n')
    expect((await resolveDefault({ 'entry.ts': entry })).targets).toEqual(['src/entry.ts:5'])
  })

  it('prefers the import over a same-named local', async () => {
    const files = {
      'entry.ts':
        "import { Entry } from './impl'\nexport default Entry\nfunction f() { const Entry = 1 }\n",
      'impl.ts': '\nexport class Entry {}\n'
    }
    expect((await resolveDefault(files)).targets).toEqual(['src/impl.ts:2'])
  })
})
