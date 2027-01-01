import { beforeEach, describe, expect, it, vi } from 'vitest'
import { escapeRegex } from '#shared/text/regex-escaping'
import {
  buildRelativeImportCandidates,
  extractImportSpecifierAtColumn,
  findLocalSymbolImport,
  joinWorktreePath
} from './import-path-resolver'
import { GRAMMAR_SPECS, type TreeSitterGrammarId } from './language-grammar-registry'
import { findNamedReexportAtCursor } from './named-reexport-specifiers'
import { scanSameFileDefinitions } from './same-file-definition-scan'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'
import { searchWorkspaceSymbols } from './workspace-symbol-resolver'

const LANGUAGE_FIXTURES: Record<
  TreeSitterGrammarId,
  { symbol: string; expectedLine: number; source: string }
> = {
  typescript: {
    symbol: 'composePrompt',
    expectedLine: 3,
    source: [
      '// composePrompt in comment',
      'const label = "composePrompt"',
      'export function composePrompt(name: string): string {',
      '  return name',
      '}',
      'composePrompt("call")'
    ].join('\n')
  },
  tsx: {
    symbol: 'UserBadge',
    expectedLine: 2,
    source: [
      '// UserBadge comment',
      'export const UserBadge = () => <span>UserBadge</span>',
      'const el = <UserBadge />'
    ].join('\n')
  },
  javascript: {
    symbol: 'formatDate',
    expectedLine: 2,
    source: [
      '// formatDate',
      'export function formatDate(d) { return String(d) }',
      'formatDate(1)'
    ].join('\n')
  },
  python: {
    symbol: 'build_index',
    expectedLine: 2,
    source: [
      '# build_index',
      'def build_index(items):',
      '    return list(items)',
      'build_index([])'
    ].join('\n')
  },
  go: {
    symbol: 'NewServer',
    expectedLine: 3,
    source: [
      'package main',
      '// NewServer',
      'func NewServer() int { return 1 }',
      'func main() { _ = NewServer() }'
    ].join('\n')
  },
  rust: {
    symbol: 'parse_frame',
    expectedLine: 2,
    source: ['// parse_frame', 'pub fn parse_frame(buf: &[u8]) -> usize { buf.len() }'].join('\n')
  },
  java: {
    symbol: 'LocalizedController',
    expectedLine: 2,
    source: [
      '// LocalizedController',
      'public class LocalizedController {',
      '  void run() {}',
      '}'
    ].join('\n')
  },
  cpp: {
    symbol: 'FLOAT32',
    expectedLine: 2,
    source: ['// FLOAT32', 'typedef float FLOAT32;', 'FLOAT32 x = 1.0f;'].join('\n')
  },
  csharp: {
    symbol: 'OrderService',
    expectedLine: 2,
    source: ['// OrderService', 'public class OrderService {', '  public void Run() {}', '}'].join(
      '\n'
    )
  },
  ruby: {
    symbol: 'calculate_tax',
    expectedLine: 2,
    source: ['# calculate_tax', 'def calculate_tax(amount)', '  amount * 0.1', 'end'].join('\n')
  },
  php: {
    symbol: 'InvoiceController',
    expectedLine: 3,
    source: ['<?php', '// InvoiceController', 'class InvoiceController {}'].join('\n')
  },
  bash: {
    symbol: 'deploy_release',
    expectedLine: 2,
    source: ['# deploy_release', 'deploy_release() {', '  echo ok', '}', 'deploy_release'].join(
      '\n'
    )
  }
}

describe('tree-sitter definition queries', () => {
  it('compiles and resolves definitions across every registered grammar while ignoring comments and calls', async () => {
    for (const spec of GRAMMAR_SPECS) {
      const fixture = LANGUAGE_FIXTURES[spec.id]
      const sites = await findDefinitionsInText(spec.id, fixture.source, fixture.symbol)
      expect(sites, `grammar ${spec.id}`).toHaveLength(1)
      expect(sites[0]?.line, `grammar ${spec.id}`).toBe(fixture.expectedLine)
    }
  })

  it('resolves C# local functions only for unqualified uses in their own scope', async () => {
    const source = `app.MapGet("/health", GetHealth);
static string GetHealth() => "ok";
class Service {
  void Run(Validator validator) {
    Validate<int>(1);
    validator.Validate(1);
    validator?.Validate(1);
    void Validate<T>(T value) {}
    Action<Action> invoke = Validate => Validate();
    Action<Action> call = delegate(Action Validate) { Validate(); };
    Action useLocal = () => { Action Validate = () => {}; Validate(); };
    Action loop = () => { foreach (Action Validate in actions) Validate(); };
    Action useOuter = () => { Validate(1); };
    Action generic = () => { Action Validate = () => {}; Validate<int>(1); };
    Action pattern = () => { if (obj is Action Validate) Validate(); };
    Action output = () => { TryGet(out var Validate); Validate(); };
    Action caught = () => { try {} catch (Exception Validate) { Log(Validate); } };
    Action resource = () => { using (IDisposable Validate = Open()) Log(Validate); };
    Action sibling = () => { Action inner = () => TryGet(out var Validate); Validate(1); };
  }
  void Other() { Validate(1); GetHealth(); }
}`
    const lines = async (line: number, name: string) => {
      const column = source.split('\n')[line - 1].lastIndexOf(name) + 1
      const { sites } = await scanSameFileDefinitions('csharp', source, name, line, column)
      return sites.map((site) => site.line)
    }
    expect(await lines(1, 'GetHealth')).toEqual([2])
    expect(await lines(5, 'Validate')).toEqual([8])
    expect(await lines(6, 'Validate')).toEqual([])
    expect(await lines(7, 'Validate')).toEqual([])
    expect(await lines(9, 'Validate')).toEqual([])
    expect(await lines(10, 'Validate')).toEqual([])
    expect(await lines(11, 'Validate')).toEqual([])
    expect(await lines(12, 'Validate')).toEqual([])
    expect(await lines(13, 'Validate')).toEqual([8])
    expect(await lines(14, 'Validate')).toEqual([8])
    expect(await lines(15, 'Validate')).toEqual([])
    expect(await lines(16, 'Validate')).toEqual([])
    expect(await lines(17, 'Validate')).toEqual([])
    expect(await lines(18, 'Validate')).toEqual([])
    expect(await lines(19, 'Validate')).toEqual([8])
    expect(await lines(21, 'Validate')).toEqual([])
    expect(await lines(21, 'GetHealth')).toEqual([])
    expect(await findDefinitionsInText('csharp', source, 'Validate')).toEqual([])
  })

  it('finds C++ functions and classes defined under a nested qualified name', async () => {
    const source = [
      'void app::Widget::draw() { ui::Theme::apply(); }',
      'app::Widget::~Widget() {}',
      'bool app::Widget::operator==(const Widget& other) const { return true; }',
      'template <typename T> void app::ui::Stack<T>::push(T value) {}',
      'class Widget::Impl { int count; };',
      'struct app::Widget::State { int id; };',
      'struct app::Options makeOptions();',
      'app::Widget::Widget() {}',
      'template <typename T> app::Stack<T>::Stack() {}'
    ].join('\n')
    const symbols = await findAllDefinitionsInText('cpp', source)
    expect(symbols.map(({ name, kind, line }) => `${line} ${kind} ${name}`)).toEqual([
      '1 function draw',
      '2 function ~Widget',
      '3 function operator==',
      '4 function push',
      '5 class Impl',
      '5 property count',
      '6 struct State',
      '6 property id',
      '7 function makeOptions',
      '8 function Widget',
      '9 function Stack'
    ])
    for (const [name, line] of [
      ['draw', 1],
      ['push', 4],
      ['Impl', 5],
      ['State', 6]
    ] as const) {
      const sites = await findDefinitionsInText('cpp', source, name)
      expect(
        sites.map((site) => site.line),
        name
      ).toEqual([line])
    }
    for (const name of ['apply', 'Widget', 'Stack']) {
      expect(await findDefinitionsInText('cpp', source, name), name).toEqual([])
    }
  })
})

describe('import-path-resolver', () => {
  it('blocks path traversal above worktree root and handles POSIX and Windows roots', () => {
    expect(buildRelativeImportCandidates('src/a.ts', '../../../etc/passwd', 'ecmascript')).toEqual(
      []
    )
    expect(buildRelativeImportCandidates('src/a.ts', './utils.js', 'ecmascript').at(0)).toBe(
      'src/utils.ts'
    )
    expect(joinWorktreePath('/repo/wt', 'src/utils.ts')).toBe('/repo/wt/src/utils.ts')
    expect(joinWorktreePath('C:\\Users\\dev\\repo', 'src/utils.ts')).toBe(
      'C:\\Users\\dev\\repo\\src\\utils.ts'
    )
    expect(joinWorktreePath('\\\\wsl.localhost\\Ubuntu\\repo', 'src/utils.ts')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\repo\\src\\utils.ts'
    )
  })

  it('extracts relative specifiers at cursor and resolves aliased local imports', () => {
    const line = `import { composePrompt as buildPrompt } from './prompts/helpers'`
    const specifier = extractImportSpecifierAtColumn(
      line,
      line.indexOf('helpers') + 1,
      'ecmascript'
    )
    expect(specifier?.specifier).toBe('./prompts/helpers')

    expect(findLocalSymbolImport(line, 'buildPrompt', 'ecmascript')).toEqual({
      specifier: './prompts/helpers',
      importedName: 'composePrompt'
    })

    // Must not over-match across earlier `export const ...` statements into a later `from`.
    const multiStatement = [
      'export const unrelated = 1;',
      'const other = 2;',
      `import { realFn } from './real'`
    ].join('\n')
    expect(findLocalSymbolImport(multiStatement, 'unrelated', 'ecmascript')).toBeNull()
    expect(findLocalSymbolImport(multiStatement, 'realFn', 'ecmascript')).toEqual({
      specifier: './real',
      importedName: 'realFn'
    })

    // Multi-line parenthesized Python relative import with comment after earlier item + alias.
    const pyMultiLine = [
      'from ..core.helpers import (',
      '    first,  # comment before next line',
      '    build_index as make_idx,  # alias',
      ')'
    ].join('\n')
    expect(findLocalSymbolImport(pyMultiLine, 'make_idx', 'python')).toEqual({
      specifier: '..core.helpers',
      importedName: 'build_index'
    })

    // Suffix-specific TypeScript ESM swaps (.mjs -> .mts, .cjs -> .cts) and file-before-dir order.
    expect(buildRelativeImportCandidates('src/a.ts', './codec.mjs', 'ecmascript')).toEqual([
      'src/codec.mts',
      'src/codec.mjs',
      'src/codec.d.mts'
    ])
    expect(buildRelativeImportCandidates('src/a.ts', './codec.cjs', 'ecmascript')).toEqual([
      'src/codec.cts',
      'src/codec.cjs',
      'src/codec.d.cts'
    ])
    const widgetCandidates = buildRelativeImportCandidates('src/a.ts', './widgets', 'ecmascript')
    expect(widgetCandidates.indexOf('src/widgets/index.ts')).toBeLessThan(
      widgetCandidates.indexOf('src/widgets')
    )

    // Bounded linear scan: 5,000 repeated `import ` tokens must return null immediately.
    const longComment = `// ${'import '.repeat(5000)}`
    expect(extractImportSpecifierAtColumn(longComment, 100, 'ecmascript')).toBeNull()
  })

  it('reads `type` as a name unless it modifies another name', () => {
    const cases = [
      ['{ type }', 'type', 'type'],
      ['{ type\n  as t }', 't', 'type'],
      ['{ type as as t }', 't', 'as'],
      ['{ type Foo as Bar }', 'Bar', 'Foo']
    ]
    for (const [clause, localName, importedName] of cases) {
      const source = `import ${clause} from './schema'`
      expect(findLocalSymbolImport(source, localName, 'ecmascript'), clause).toEqual({
        specifier: './schema',
        importedName
      })
    }
  })

  it('follows import and re-export aliases with non-ASCII identifiers', () => {
    expect(
      findLocalSymbolImport(`import { 计数 as total } from './impl'`, 'total', 'ecmascript')
    ).toEqual({ specifier: './impl', importedName: '计数' })
    expect(
      findLocalSymbolImport(`import { total as 计数 } from './impl'`, '计数', 'ecmascript')
    ).toEqual({ specifier: './impl', importedName: 'total' })
    expect(findLocalSymbolImport(`import 计数 from './impl'`, '计数', 'ecmascript')).toEqual({
      specifier: './impl',
      importedName: '计数',
      isDefault: true
    })
    expect(
      findLocalSymbolImport(`import * as 命名空间 from './impl'`, '命名空间', 'ecmascript')
    ).toEqual({ specifier: './impl', importedName: '命名空间', isNamespace: true })

    const reexport = `export { 计数 as total } from './impl'`
    expect(findNamedReexportAtCursor(reexport, 1, reexport.indexOf('total') + 1, 'total')).toEqual(
      { specifier: './impl', importedName: '计数' }
    )
  })
})

describe('destructured bindings, default imports, shadowing, and cache safety', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('isolates cache by modelInstanceId, passes ripgrep filters, and skips caching failed reads', async () => {
    let failReads = true
    const searchFiles = vi.fn(async () => ({
      files: [{ filePath: '/repo/src/target.ts', relativePath: 'src/target.ts', matches: [] }],
      totalMatches: 1,
      truncated: false
    }))
    const host: DefinitionSearchHost = {
      searchFiles,
      pathsExist: async (paths) => paths.map(() => false),
      readFile: async () => {
        if (failReads) {
          throw new Error('transient read error')
        }
        return { content: 'export function targetSym() {}\n' }
      }
    }

    const base = {
      worktreePath: '/repo',
      filePath: '/repo/src/caller.ts',
      relativePath: 'src/caller.ts',
      languageId: 'typescript',
      sourceText: 'targetSym()\n',
      lineText: 'targetSym()',
      lineNumber: 1,
      column: 2,
      symbolName: 'targetSym',
      contentVersion: 1
    }

    // Transient read failure returns empty without caching the miss.
    expect(await resolveSymbolDefinitions({ ...base, modelInstanceId: 1 }, host)).toEqual([])
    expect(searchFiles).toHaveBeenCalledWith(
      expect.objectContaining({
        includePattern: expect.stringContaining('*.ts'),
        excludePattern: '/src/caller.ts'
      }),
      undefined
    )

    // Retry immediately succeeds once read recovers.
    failReads = false
    const recovered = await resolveSymbolDefinitions({ ...base, modelInstanceId: 1 }, host)
    expect(recovered[0]?.relativePath).toBe('src/target.ts')

    // Distinct modelInstanceId (e.g. diff original vs modified pane) does not share cache slot.
    const original = await resolveSymbolDefinitions(
      {
        ...base,
        modelInstanceId: 2,
        sourceText: 'export function targetSym() {}\ntargetSym()\n',
        lineNumber: 2
      },
      host
    )
    expect(original[0]?.relativePath).toBe('src/caller.ts')
    expect(original[0]?.line).toBe(1)
  })
})

describe('concurrency, cancellation, and size bounds', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('handles concurrent multi-language parses without cross-language parser interference', async () => {
    const grammars: TreeSitterGrammarId[] = ['typescript', 'python', 'go', 'rust', 'java', 'cpp']
    const results = await Promise.all(
      grammars.map((id) =>
        findDefinitionsInText(id, LANGUAGE_FIXTURES[id].source, LANGUAGE_FIXTURES[id].symbol)
      )
    )
    for (let i = 0; i < grammars.length; i += 1) {
      const id = grammars[i]
      expect(results[i], `concurrent ${id}`).toHaveLength(1)
      expect(results[i]?.[0]?.line, `concurrent ${id}`).toBe(LANGUAGE_FIXTURES[id].expectedLine)
    }
  })

  it('skips binary/oversized files and does not cache cancelled lookups', async () => {
    const controller = new AbortController()
    controller.abort()
    const searchFiles = vi.fn(async () => ({
      files: [
        { filePath: '/repo/src/huge.ts', relativePath: 'src/huge.ts', matches: [] },
        { filePath: '/repo/src/bin.ts', relativePath: 'src/bin.ts', matches: [] },
        { filePath: '/repo/src/good.ts', relativePath: 'src/good.ts', matches: [] }
      ],
      totalMatches: 3,
      truncated: false
    }))
    const host: DefinitionSearchHost = {
      searchFiles,
      pathsExist: async (paths) => paths.map(() => false),
      readFile: async (filePath) => {
        if (filePath.endsWith('huge.ts')) {
          return { content: `export function targetFn() {}\n${'x'.repeat(600_000)}` }
        }
        if (filePath.endsWith('bin.ts')) {
          return { content: 'export function targetFn() {}', isBinary: true }
        }
        return { content: 'export function targetFn() { return 1 }\n' }
      }
    }

    const baseReq = {
      worktreePath: '/repo',
      filePath: '/repo/src/caller.ts',
      relativePath: 'src/caller.ts',
      languageId: 'typescript',
      sourceText: 'targetFn()\n',
      lineText: 'targetFn()',
      lineNumber: 1,
      column: 2,
      symbolName: 'targetFn'
    }

    // Aborted call returns empty without calling search or caching.
    expect(await resolveSymbolDefinitions({ ...baseReq, signal: controller.signal }, host)).toEqual(
      []
    )
    expect(searchFiles).not.toHaveBeenCalled()

    // Subsequent non-aborted call succeeds and skips huge + binary files.
    const hits = await resolveSymbolDefinitions(baseReq, host)
    expect(hits.map((h) => h.relativePath)).toEqual(['src/good.ts'])
  })
})

it('finds a declaration when the uses of its name alone fill the search cap', async () => {
  const uses = 'shop.Save(); Order.find; list.save!; $el(1);\n'.repeat(400)
  const files: Record<string, string> = {
    '/repo/a.cs': uses,
    '/repo/a.go': `package stock\nfunc ready() {\n${'    send(StatusReady)\n'.repeat(201)}}\n`,
    '/repo/types.go': 'package stock\nconst (\n\tStatusOpen = iota\n\tStatusReady\n)\n',
    '/repo/a.js': uses,
    '/repo/a.rb': uses,
    '/repo/a.rs': `fn log<T: Wire>() {\n${'    emit_line!(T::FRAME_SIZE);\n'.repeat(222)}}\n`,
    '/repo/z_macros.rs': 'macro_rules! emit_line { ($value:expr) => { let _ = $value; }; }\n',
    '/repo/a.ts': `class Lane {\n  isDisposed(): boolean {\n  }\n}\n${'lane.isDisposed()\n'.repeat(400)}`,
    '/repo/z.cs': 'class Shop\n{\n  public async Task<int> Save(int id)\n  {\n  }\n}\n',
    '/repo/z.js': 'export const $el = 1\n',
    '/repo/z.rb': 'class Shop::Order\n  def self.find(id) = id\n  def save! = 1\nend\n',
    '/repo/z.ts': 'export const isDisposed = false\n'
  }
  for (let index = 0; index < 20; index++) {
    files[`/repo/longer-${index}.ts`] = `export function indexForKey${index}(): void {}\n`
    files[`/repo/page-${index}.tsx`] = 'export default withAuth(Page)\n'
    files[`/repo/spec-${index}.rb`] = 'travel_to(date) { go }\n'
    files[`/repo/job-${index}.py`] = 'async with open_db() as db:\n    pass\n'
    files[`/repo/cart-${index}.cc`] = 'void add() {\n  const Basket basket;\n}\n'
    files[`/repo/local-${index}.ts`] =
      'function run() {\n  let indexFor: Index\n  const FRAME_SIZE: () => number = () => 1\n}\n'
    files[`/repo/use-${index}.rs`] = 'fn f() {\n    let x = Frame::MAX_LEN;\n}\n'
  }
  files['/repo/nested.ts'] =
    'function build() {\n  const indexFor = (a: string) => {\n    return a\n  }\n}\n'
  files['/repo/with-auth.tsx'] = 'export function withAuth(page: Page) {}\n'
  files['/repo/time.rb'] = 'def travel_to(date)\nend\n'
  files['/repo/store.py'] = 'def open_db():\n    pass\n'
  files['/repo/shop.h'] = 'class Basket {\n};\n'
  files['/repo/z.rs'] = 'impl Frame {\n    const MAX_LEN: usize = 3;\n}\n'
  files['/repo/z_wire.rs'] = 'pub trait Wire {\n    const FRAME_SIZE: usize;\n}\n'
  const host: DefinitionSearchHost = {
    searchFiles: async ({ query, useRegex, caseSensitive, maxResults = 0, includePattern }) => {
      const pattern = new RegExp(useRegex ? query : escapeRegex(query), caseSensitive ? '' : 'i')
      const suffix = includePattern?.match(/^\*(\.\w+)$/)?.[1]
      const sources = Object.entries(files).filter(([path]) => !suffix || path.endsWith(suffix))
      const lines = sources.flatMap(([filePath, text]) =>
        text.split('\n').map((lineContent, index) => ({ filePath, lineContent, line: index + 1 }))
      )
      const hits = lines.filter((line) => pattern.test(line.lineContent)).slice(0, maxResults)
      return {
        files: [...Map.groupBy(hits, (hit) => hit.filePath)].map(([filePath, rows]) => ({
          filePath,
          relativePath: filePath.slice('/repo/'.length),
          matches: rows.map((row) => ({ ...row, column: 1, matchLength: 1 }))
        })),
        totalMatches: hits.length,
        truncated: hits.length === maxResults
      }
    },
    readFile: async (filePath) => ({ content: files[filePath] }),
    pathsExist: async (paths) => paths.map(() => false)
  }

  const search = (query: string) => searchWorkspaceSymbols({ worktreePath: '/repo', query }, host)
  const declarations: [string, string, number][] = [
    ['Save', 'z.cs', 3],
    ['Order', 'z.rb', 1],
    ['find', 'z.rb', 2],
    ['save!', 'z.rb', 3],
    ['emit_line', 'z_macros.rs', 1],
    ['FRAME_SIZE', 'z_wire.rs', 2],
    ['StatusReady', 'types.go', 4],
    ['$el', 'z.js', 1],
    // The uses include the declaration itself, and z.ts declares the same name.
    ['isDisposed', 'a.ts', 2]
  ]
  for (const [symbolName, relativePath, line] of declarations) {
    const [symbol] = await search(symbolName)
    expect(symbol).toMatchObject({ name: symbolName, relativePath, line })

    const caller = `caller${relativePath.slice(1)}`
    const definitions = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: `/repo/${caller}`,
        relativePath: caller,
        languageId: '',
        sourceText: '',
        lineText: '',
        lineNumber: 1,
        column: 1,
        symbolName
      },
      host
    )
    expect(definitions).toMatchObject([{ relativePath, line }])
  }

  // Below the cap, but more files match each name than are parsed.
  const belowCap: [string, string, number][] = [
    ['indexFor', 'nested.ts', 2],
    ['withAuth', 'with-auth.tsx', 1],
    ['travel_to', 'time.rb', 1],
    ['open_db', 'store.py', 1],
    ['Basket', 'shop.h', 1],
    ['MAX_LEN', 'z.rs', 2]
  ]
  for (const [query, relativePath, line] of belowCap) {
    const [symbol] = await search(query)
    expect(symbol).toMatchObject({ name: query, relativePath, line })
  }

  const method = { name: 'loadOrder', relativePath: 'orders.ts', line: 2, column: 3 }
  files['/repo/orders.ts'] = 'export const orders = {\n  loadOrder: async (id) => id\n}\n'
  for (const extraCalls of [0, 9]) {
    const page = `export const page = orders.loadOrder(0)\n${'orders.loadOrder(1)\n'.repeat(extraCalls)}`
    for (let i = 0; i < 16; i++) {
      files[`/repo/page${i}.ts`] = page
    }
    expect(await search('loadOrder')).toMatchObject([method])
  }

  for (let i = 0; i < 15; i++) {
    files[`/repo/a${i}.js`] = 'cart.getTotal()\n'
  }
  files['/repo/z-cart.js'] = 'exports.getTotal = () => 42\n'
  files['/repo/zz-options.js'] = 'register({\n  getTotal: () => null\n})\n'
  expect(await search('getTotal')).toMatchObject([{ relativePath: 'z-cart.js' }])

  // Stories with the same object function must not push out the declaration they use.
  for (let i = 0; i < 16; i++) {
    files[`/repo/a${i}.stories.ts`] = 'export const S = { renderChart: () => null }\n'.repeat(4)
  }
  const calls = 'renderChart()\n'.repeat(160)
  files['/repo/render-chart.ts'] = `export function renderChart() {}\n${calls}`
  expect((await search('renderChart'))[0]).toMatchObject({ relativePath: 'render-chart.ts' })

  // Why: Python module constants have no declaration keyword, so imports used to outrank them at the cap.
  const pythonHits = []
  for (const usesPerImporter of [0, 9]) {
    const importer = `from settings import API_URL\n${'client.get(API_URL)\n'.repeat(usesPerImporter)}`
    for (let index = 0; index < 16; index++) {
      files[`/repo/api/client${index}.py`] = importer
    }
    files['/repo/settings.py'] = 'API_URL = "https://api.example.com"\n'
    pythonHits.push(await search('API_URL'))
  }
  const assignment = { name: 'API_URL', relativePath: 'settings.py', line: 1, column: 1 }
  expect(pythonHits).toMatchObject([[assignment], [assignment]])

  for (let index = 0; index < 32; index++) {
    files[`/repo/routes/route${index}.py`] = 'router = APIRouter()\n'
  }
  files['/repo/routing.py'] = 'class Router:\n    pass\n'
  expect(await search('router')).toContainEqual(
    expect.objectContaining({ name: 'Router', relativePath: 'routing.py', line: 1 })
  )

  for (let index = 0; index < 2000; index++) {
    files[`/repo/pkg/m${index}.py`] = 'logger = getLogger(__name__)\n'
  }
  files['/repo/zlog.py'] = 'class Logger:\n    pass\n'
  expect(await search('Logger')).toContainEqual(
    expect.objectContaining({ name: 'Logger', relativePath: 'zlog.py' })
  )
})

it('resolves a Go package qualifier through imports and scope instead of the caller package', async () => {
  const caller = `package api
import "errors"
import (
	st "shop/store"
	"shop/store"
	"shop/yaml/v3"
	"shop/go-weird/v9"
	. "shop/dot"
	_ "shop/blank"
)
type box struct{}
func (box) New() int { return 1 }
func a() { _ = store.New() }
func b() { _ = st.New() }
func c() { _ = yaml.New() }
func d() { _ = weird.New() }
func e() { _ = errors.New("x") }
func f() { store := store.New(); _ = store }
func g(store box) { _ = store.New() }
func h() { store := box{}; _ = store.New() }
func i() { for _, store := range []box{} { _ = store.New() } }
func j() { _ = logger.New() }
func k(b box) { _ = b.New() }
func l() { _ = New() }
func m(store box, n store.New) {}
`
  const files: Record<string, string> = {
    '/repo/api/caller.go': caller,
    '/repo/api/logger.go': 'package api\nvar logger box\n',
    '/repo/api/server.go': 'package api\nfunc New() int { return 2 }\n',
    '/repo/api/globals.go': 'package api\nvar spare lamp\nfunc (lamp) weird() {}\n',
    // The import path does not spell `misc`, so nothing here says whether `spare` is a package.
    '/repo/api/odd.go':
      'package api\nimport "shop/odd"\ntype lamp struct{}\nfunc (lamp) New() int { return 7 }\nvar _ = misc.Value\nvar _ = spare.New()\n',
    '/repo/go-weird/v9/weird.go': 'package weird\nfunc New() int { return 3 }\n',
    '/repo/store/store.go': 'package store\n// New opens it.\nfunc New() int { return 4 }\n',
    '/repo/store/store_test.go':
      'package store_test\nimport "shop/store"\nfunc New() int { return 5 }\nvar _ = store.New()\n',
    '/repo/yaml/v3/yaml.go': 'package yaml\nfunc New() int { return 6 }\nfunc (y) New() {}\n',
    '/repo/cb/cb.go':
      'package cb\n// extern int New();\nimport "C"\n//export New\nfunc New() int { return 8 }\nvar _ = C.New()\n',
    // `shop/cache` may be the module root or a nested folder, so both stay on offer.
    '/repo/cmd/main.go': 'package main\nimport "shop/cache"\nvar _ = cache.New()\n',
    // `v2` is a sibling's variable; `v1` is only a method and a local there, so it is the import.
    '/repo/ver/caller.go':
      'package ver\nimport (\n\t"shop/disk/v2"\n\t"shop/core/v1"\n)\nvar _ = v2.New()\nvar _ = v1.New()\n',
    '/repo/ver/disk.go':
      'package ver\ntype box struct{}\nvar v2 box\nfunc (box) New() int { return 12 }\nfunc (box) v1() { var v1 box; _ = v1 }\n',
    '/repo/disk/v2/disk.go': 'package disk\nfunc New() int { return 13 }\n',
    '/repo/core/v1/core.go': 'package v1\n\nfunc New() int { return 14 }\nfunc f() {const New=1}\n',
    '/repo/cache.go': 'package cache\nfunc New() int { return 10 }\n',
    '/repo/internal/cache/cache.go': 'package cache\n\nfunc New() int { return 11 }\n',
    // More packages near the caller than the resolver reads.
    ...Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [
        `/repo/api/p${i}/p.go`,
        `package p${i}\nfunc New() int { return 9 }\n`
      ])
    )
  }
  const host: DefinitionSearchHost = {
    searchFiles: async ({ query }) => {
      const hits = Object.keys(files).filter((filePath) => files[filePath].includes(query))
      return {
        files: hits.map((filePath) => ({
          filePath,
          relativePath: filePath.slice('/repo/'.length),
          matches: []
        })),
        totalMatches: hits.length,
        truncated: false
      }
    },
    readFile: async (filePath) => ({ content: files[filePath] }),
    pathsExist: async (paths) => paths.map((path) => path in files),
    listDir: async (dirPath) =>
      Object.keys(files)
        .filter((path) => path.slice(0, path.lastIndexOf('/')) === dirPath)
        .map((path) => ({ name: path.slice(path.lastIndexOf('/') + 1), isDirectory: false }))
  }
  const requestNewOnLine = (relativePath: string, lineNumber: number) => {
    const sourceText = files[`/repo/${relativePath}`]
    const lineText = sourceText.split('\n')[lineNumber - 1]
    return {
      worktreePath: '/repo',
      filePath: `/repo/${relativePath}`,
      relativePath,
      languageId: 'go',
      sourceText,
      lineText,
      lineNumber,
      column: lineText.lastIndexOf('New') + 1,
      symbolName: 'New'
    }
  }

  const expected: [string, number, string[]][] = [
    ['api/caller.go', 13, ['store/store.go:3']],
    ['api/caller.go', 14, ['store/store.go:3']],
    ['api/caller.go', 15, ['yaml/v3/yaml.go:2']],
    ['api/caller.go', 16, ['go-weird/v9/weird.go:2']],
    ['api/caller.go', 17, []],
    ['api/caller.go', 18, ['store/store.go:3']],
    ['api/caller.go', 25, ['store/store.go:3']],
    ['store/store_test.go', 4, ['store/store.go:3']],
    ['cmd/main.go', 3, ['internal/cache/cache.go:3', 'cache.go:2']],
    ['ver/caller.go', 6, ['ver/disk.go:4']],
    ['ver/caller.go', 7, ['core/v1/core.go:3']],
    // cgo's `C` also reaches the caller's own exported functions.
    ['cb/cb.go', 6, ['cb/cb.go:5']],
    // Values, including ones that shadow the import, keep the caller's own method.
    ['api/caller.go', 19, ['api/caller.go:12']],
    ['api/caller.go', 20, ['api/caller.go:12']],
    ['api/caller.go', 21, ['api/caller.go:12']],
    ['api/caller.go', 22, ['api/caller.go:12']],
    ['api/caller.go', 23, ['api/caller.go:12']],
    ['api/caller.go', 24, ['api/caller.go:12']],
    ['api/odd.go', 6, ['api/odd.go:4']]
  ]
  const actual: typeof expected = []
  for (const [relativePath, line] of expected) {
    const targets = await resolveSymbolDefinitions(requestNewOnLine(relativePath, line), host)
    actual.push([relativePath, line, targets.map((t) => `${t.relativePath}:${t.line}`)])
  }
  expect(actual).toEqual(expected)

  const hoverNewOnLine = (relativePath: string, line: number) =>
    resolveSymbolHoverPreview(requestNewOnLine(relativePath, line), host, () => 'go')
  expect(await hoverNewOnLine('api/caller.go', 13)).toBeNull()
  expect((await hoverNewOnLine('api/caller.go', 19))?.locationLabel).toBe('api/caller.go:12')
  expect((await hoverNewOnLine('api/odd.go', 6))?.locationLabel).toBe('api/odd.go:4')
})

it('opens the parameter or local variable that a plain name means, not a same-named definition elsewhere', async () => {
  const other = 'export const opts = 1\nexport class load {}\nopts\n'
  // `|` marks the click and `^` the expected target; without `^` the other file is right.
  const cases: [string, string][] = [
    ['a.ts', 'function run(^opts: Options) {\n  return |opts.x\n}'],
    ['a.ts', "import { opts } from './other'\nconst run = (^opts) => |opts"],
    ['a.ts', 'function run({ a: { ^opts } }) {\n  return { |opts }\n}'],
    ['a.ts', 'try {} catch (^opts) {\n  log(|opts)\n}'],
    ['a.ts', 'for (const ^opts of all) {\n  log(|opts)\n}'],
    ['a.ts', 'function run(opts) {\n  return all.map((^opts) => |opts)\n}'],
    ['a.ts', 'function a() {\n  const opts = 1\n}\nfunction b(^opts) {\n  return |opts\n}'],
    ['a.ts', "import { opts } from './other'\nfunction run(first = |opts) {}"],
    ['a.ts', "import { opts } from './other'\nfunction run(opts) {}\n|opts"],
    ['a.ts', "import { load } from './other'\nrun(function load() {})\n|load()"],
    ['a.py', 'def run(^opts):\n    opts = opts or 1\n    return |opts'],
    ['a.py', 'def run():\n    with open(p) as ^opts:\n        return |opts'],
    ['a.py', 'def run(p):\n    match p:\n        case [_] as ^opts:\n            return |opts'],
    ['a.py', 'def run():\n    return [|opts for ^opts in all]'],
    [
      'a.py',
      'from .other import load\ndef run():\n    try:\n        go()\n    except |load:\n        pass'
    ],
    [
      'a.py',
      'def run():\n    try:\n        from .other import load\n    except ImportError:\n        load = None\n    return |load'
    ],
    ['a.ts', "import * as opts from './other'\nfunction run(opts: |opts.Node) {}"],
    ['a.ts', "import * as opts from './other'\nfunction run(opts: |opts.sub.Node) {}"],
    ['a.ts', 'const run = function opts(^opts) {\n  return |opts\n}'],
    ['a.ts', 'const run = function* opts(^opts) {\n  yield |opts\n}'],
    ['a.ts', 'const run = function ^|opts(opts) {}'],
    ['a.ts', 'function ^|opts(opts) {}'],
    [
      'a.ts',
      'function run(opts) {\n  return () => {\n    if (x) { var ^opts = 1 }\n    |opts\n  }\n}'
    ],
    ['a.py', 'class A:\n    def ^|opts(self, opts):\n        pass'],
    ['a.py', 'def run(opts):\n    from .other import |opts as alias'],
    [
      'a.py',
      'class A:\n    def ^opts(self): pass\ndef run(opts):\n    match x:\n        case A.|opts: pass'
    ],
    ['a.py', 'def run(^opts):\n    match x:\n        case |opts.VALUE: pass'],
    ['a.py', '^opts = 1\nclass A:\n    opts = 2\n    x = [|opts for _ in y]'],
    ['a.py', 'def run(^opts):\n    return [opts for opts in |opts.all]'],
    ['a.py', '^opts = 1\ndef run(opts=|opts):\n    pass'],
    ['a.py', '^opts = 1\ndef run():\n    global opts\n    opts = 2\n    return |opts'],
    [
      'a.py',
      '^opts = 1\ndef outer(opts):\n    def inner():\n        global opts\n        return |opts'
    ],
    [
      'a.py',
      'def outer():\n    def ^opts(): pass\n    class C:\n        nonlocal opts\n        opts = None\n        x = |opts'
    ],
    ['a.ts', 'const ^opts = 1\nfunction run(first = |opts) {\n  var opts = 2\n}'],
    [
      'a.py',
      'def outer(^opts):\n    class C:\n        global opts\n        def f(self):\n            return |opts'
    ]
  ]
  const positionOf = (text: string, index: number) => {
    const lines = text.slice(0, index).split('\n')
    return { line: lines.length, column: lines.at(-1)!.length + 1 }
  }
  const actual: string[] = []
  const expected: string[] = []
  for (const [file, marked] of cases) {
    const extension = file.slice(1)
    const otherText = extension === '.py' ? 'opts = 1\nclass load: pass\n' : other
    const click = positionOf(marked.replace('^', ''), marked.replace('^', '').indexOf('|'))
    const target = positionOf(marked.replace('|', ''), marked.replace('|', '').indexOf('^'))
    const sourceText = marked.replace(/[|^]/g, '')
    const lineText = sourceText.split('\n')[click.line - 1]
    const symbolName = /^\w+/.exec(lineText.slice(click.column - 1))![0]
    clearDefinitionResolutionCache()
    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: `/repo/${file}`,
        relativePath: file,
        languageId: extension === '.py' ? 'python' : 'typescript',
        sourceText,
        lineText,
        lineNumber: click.line,
        column: click.column,
        symbolName
      },
      {
        searchFiles: async () => ({
          files: [
            {
              filePath: `/repo/other${extension}`,
              relativePath: `other${extension}`,
              matches: [{ line: 1, column: 1, matchLength: 4, lineContent: otherText }]
            }
          ],
          totalMatches: 1,
          truncated: false
        }),
        readFile: async () => ({ content: otherText }),
        pathsExist: async (paths) => paths.map((path) => path === `/repo/other${extension}`)
      }
    )
    actual.push(
      `${marked}\n=> ${targets.map((t) => (t.relativePath === file ? `${t.line}:${t.column}` : t.relativePath)).join()}`
    )
    expected.push(
      `${marked}\n=> ${marked.includes('^') ? `${target.line}:${target.column}` : `other${extension}`}`
    )
  }
  expect(actual).toEqual(expected)
})
