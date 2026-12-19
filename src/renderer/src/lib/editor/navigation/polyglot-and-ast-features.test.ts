import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  findDocumentHighlightsInText,
  findLinkedJsxTagRangesInText,
  isCursorLikelyInJsxTagName
} from './ast-editor-queries'
import { clearComposerPsr4Cache } from './language-import-resolvers'
import { clearJavaSiblingDirCache } from './package-sibling-resolver'
import {
  findCppLocalSymbolCandidates,
  findJavaLocalSymbolImport,
  findPythonAbsoluteSymbolImport,
  stripPythonTripleQuotedStrings
} from './polyglot-import-resolvers'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

describe('Python, Java, and C/C++ direct import & sibling resolution (zero ripgrep)', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearComposerPsr4Cache()
    clearJavaSiblingDirCache()
  })

  it('resolves Python repo-local absolute imports (`from app.pkg import fn as alias`, `src/` layout, and `import pkg.mod`) without ripgrep', async () => {
    const files: Record<string, string> = {
      '/repo/src/app/billing.py': [
        '# Charges a customer card.',
        'def charge_card(amount: int) -> bool:',
        '    return amount > 0',
        ''
      ].join('\n')
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }

    const pyCaller = `from app.billing import charge_card as bill\nbill(42)\n`
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app/main.py',
        relativePath: 'src/app/main.py',
        languageId: 'python',
        sourceText: pyCaller,
        lineText: 'bill(42)',
        lineNumber: 2,
        column: 2,
        symbolName: 'bill'
      },
      host,
      () => 'python'
    )
    expect(hover?.signature).toBe('def charge_card(amount: int) -> bool:')
    expect(hover?.locationLabel).toBe('src/app/billing.py:2')
    expect(searchFiles).not.toHaveBeenCalled()

    // `import app.billing as b` resolves as a module target (line 1) even without a `def b`.
    const modTargets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app/main.py',
        relativePath: 'src/app/main.py',
        languageId: 'python',
        sourceText: `import app.billing as b\nb.charge_card(1)\n`,
        lineText: 'b.charge_card(1)',
        lineNumber: 2,
        column: 1,
        symbolName: 'b',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(modTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['src/app/billing.py:1'])

    const subMod = findPythonAbsoluteSymbolImport(`from app import billing\n`, 'billing')
    expect(subMod?.pythonSubmoduleCandidates).toContain('src/app/billing.py')
  })

  it('resolves Java explicit/static imports (across src/test/java -> src/main/java) and same-package siblings with package checks', async () => {
    const files: Record<string, string> = {
      '/repo/svc/src/main/java/com/acme/billing/InvoiceService.java': [
        'package com.acme.billing;',
        '/** Creates customer invoices. */',
        'public class InvoiceService {',
        '  public static void issue() {}',
        '}',
        ''
      ].join('\n'),
      '/repo/svc/src/main/java/com/acme/app/Helper.java': [
        'package com.acme.app;',
        'public class Helper {}',
        ''
      ].join('\n'),
      '/repo/svc/src/main/java/com/acme/app/WrongPkg.java': [
        'package com.other;',
        'public class Helper {}',
        ''
      ].join('\n')
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir: async () => [
        { name: 'Main.java', isDirectory: false },
        { name: 'WrongPkg.java', isDirectory: false },
        { name: 'Helper.java', isDirectory: false }
      ]
    }

    // Test file under `svc/src/test/java` imports class from `svc/src/main/java`.
    const testSrc = [
      'package com.acme.app;',
      'import com.acme.billing.InvoiceService;',
      'class MainTest { InvoiceService svc; }',
      ''
    ].join('\n')
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/svc/src/test/java/com/acme/app/MainTest.java',
        relativePath: 'svc/src/test/java/com/acme/app/MainTest.java',
        languageId: 'java',
        sourceText: testSrc,
        lineText: 'class MainTest { InvoiceService svc; }',
        lineNumber: 3,
        column: 20,
        symbolName: 'InvoiceService'
      },
      host,
      () => 'java'
    )
    expect(hover?.locationLabel).toBe('svc/src/main/java/com/acme/billing/InvoiceService.java:3')
    expect(hover?.docComment).toBe('Creates customer invoices.')
    expect(searchFiles).not.toHaveBeenCalled()

    // Same-package sibling `.java` resolves `Helper.java` and skips mismatched `package com.other;`.
    const siblingTargets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/svc/src/main/java/com/acme/app/Main.java',
        relativePath: 'svc/src/main/java/com/acme/app/Main.java',
        languageId: 'java',
        sourceText: `package com.acme.app;\nclass Main { Helper h; }\n`,
        lineText: 'class Main { Helper h; }',
        lineNumber: 2,
        column: 15,
        symbolName: 'Helper',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(siblingTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'svc/src/main/java/com/acme/app/Helper.java:2'
    ])

    // Static import resolves to declaring class file.
    const staticImp = findJavaLocalSymbolImport(
      `package com.acme.app;\nimport static com.acme.billing.InvoiceService.issue;\n`,
      'svc/src/main/java/com/acme/app/Main.java',
      'issue'
    )
    expect(staticImp?.candidates).toContain(
      'svc/src/main/java/com/acme/billing/InvoiceService.java'
    )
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
})

describe('AST Document Highlight (Write vs Read, comment/string exclusion)', () => {
  it('highlights declaration as Write and usages as Read while skipping comments, strings, and keywords', async () => {
    const src = [
      '// computeTotal is mentioned in a comment',
      'function computeTotal(n: number) {',
      '  const label = "computeTotal"',
      '  return n + 1',
      '}',
      'const out = computeTotal(5)',
      ''
    ].join('\n')

    const onUsage = await findDocumentHighlightsInText('typescript', src, 6, 15, 'computeTotal')
    expect(onUsage).toEqual([
      { line: 2, column: 10, endLine: 2, endColumn: 22, isDeclaration: true },
      { line: 6, column: 13, endLine: 6, endColumn: 25, isDeclaration: false }
    ])

    // Cursor inside comment or string returns empty highlights.
    expect(await findDocumentHighlightsInText('typescript', src, 1, 5, 'computeTotal')).toEqual([])
    expect(await findDocumentHighlightsInText('typescript', src, 3, 20, 'computeTotal')).toEqual([])
  })
})

describe('AST Linked JSX/TSX Tag Editing (#45073)', () => {
  it('pairs opening/closing tags, member tags, and nested same-name tags while ignoring generics, comparisons, self-closing tags, and fragments', async () => {
    const tsx = [
      'type Box<T> = { items: Array<T> }',
      'const check = a < b',
      'export function Demo() {',
      '  return (',
      '    <Modal.Header>',
      '      <div>',
      '        <div>inner</div>',
      '        <Input />',
      '        <>frag</>',
      '      </div>',
      '    </Modal.Header>',
      '  )',
      '}',
      ''
    ].join('\n')

    // Member expression tag `<Modal.Header>` <-> `</Modal.Header>` (from opening and closing, including end of tag name).
    const openMember = await findLinkedJsxTagRangesInText('tsx', tsx, 5, 8)
    expect(openMember).toEqual({
      open: { line: 5, column: 6, endLine: 5, endColumn: 18 },
      close: { line: 11, column: 7, endLine: 11, endColumn: 19 }
    })
    const closeMemberAtEnd = await findLinkedJsxTagRangesInText('tsx', tsx, 11, 19)
    expect(closeMemberAtEnd).toEqual(openMember)

    // Nested same-name `<div>`: outer pairs with line 10, inner pairs with line 7!
    const outerDiv = await findLinkedJsxTagRangesInText('tsx', tsx, 6, 9)
    expect(outerDiv).toEqual({
      open: { line: 6, column: 8, endLine: 6, endColumn: 11 },
      close: { line: 10, column: 9, endLine: 10, endColumn: 12 }
    })
    const innerDiv = await findLinkedJsxTagRangesInText('tsx', tsx, 7, 11)
    expect(innerDiv).toEqual({
      open: { line: 7, column: 10, endLine: 7, endColumn: 13 },
      close: { line: 7, column: 21, endLine: 7, endColumn: 24 }
    })

    // TypeScript generics, comparisons, self-closing tags, and fragments must return null.
    expect(await findLinkedJsxTagRangesInText('tsx', tsx, 1, 10)).toBeNull()
    expect(await findLinkedJsxTagRangesInText('tsx', tsx, 1, 30)).toBeNull()
    expect(await findLinkedJsxTagRangesInText('tsx', tsx, 2, 16)).toBeNull()
    expect(await findLinkedJsxTagRangesInText('tsx', tsx, 8, 12)).toBeNull()
    expect(await findLinkedJsxTagRangesInText('tsx', tsx, 9, 10)).toBeNull()

    // Namespaced JSX tag `<svg:path>` pairs cleanly too.
    const svgPair = await findLinkedJsxTagRangesInText(
      'tsx',
      `const x = <svg:path>hi</svg:path>\n`,
      1,
      15
    )
    expect(svgPair).toEqual({
      open: { line: 1, column: 12, endLine: 1, endColumn: 20 },
      close: { line: 1, column: 25, endLine: 1, endColumn: 33 }
    })
  })
})

describe('Co-worker review regression invariants', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearComposerPsr4Cache()
    clearJavaSiblingDirCache()
  })

  it('prevents Java wildcard shadowing, preserves imports after `// /*`, jumps Python module aliases to line 1, and highlights PHP `$foo` + Bash `"$x"`', async () => {
    // Java explicit import beats earlier wildcard import, and `// /*` comment does not erase imports.
    const javaImp = findJavaLocalSymbolImport(
      [
        '// note about /* comment syntax',
        'package com.acme.app;',
        'import static com.acme.Other.*;',
        'import com.acme.billing.InvoiceService;',
        '/** Javadoc */',
        'class Main { InvoiceService svc; }'
      ].join('\n'),
      'svc/src/main/java/com/acme/app/Main.java',
      'InvoiceService'
    )
    expect(javaImp?.candidates[0]).toBe('svc/src/main/java/com/acme/billing/InvoiceService.java')
    expect(javaImp?.candidates.some((c) => c.includes('Other.java'))).toBe(false)

    // Python `import app.billing as b` jumps to line 1 even if `billing.py` defines `b = 0`.
    const pyFiles: Record<string, string> = {
      '/repo/app/billing.py': '# billing\n\n\nb = 0\n'
    }
    const pyTargets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/app/main.py',
        relativePath: 'app/main.py',
        languageId: 'python',
        sourceText: `import app.billing as b\nb\n`,
        lineText: 'b',
        lineNumber: 2,
        column: 1,
        symbolName: 'b',
        disableWorkspaceSearch: true
      },
      {
        searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
        readFile: async (p) => (pyFiles[p] ? { content: pyFiles[p] } : null),
        pathsExist: async (paths) => paths.map((p) => p in pyFiles)
      }
    )
    expect(pyTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['app/billing.py:1'])

    // PHP `$foo` variable (including `"$foo"` interpolation) highlights `$foo = 1` as Write.
    const phpSrc = `<?php\n$foo = 1;\n$msg = "$foo";\necho $foo;\n`
    const phpHits = await findDocumentHighlightsInText('php', phpSrc, 2, 1, '$foo')
    expect(phpHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [2, true],
      [3, false],
      [4, false]
    ])

    // Bash interpolated `"$x ${x}"` highlights `x=1` as Write.
    const bashSrc = `x=1\necho "$x \${x}"\n`
    const bashHits = await findDocumentHighlightsInText('bash', bashSrc, 1, 1, 'x')
    expect(bashHits.map((h) => `${h.line}:${h.column}:${h.isDeclaration}`)).toEqual([
      '1:1:true',
      '2:8:false',
      '2:12:false'
    ])

    // Python local assignment inside function highlights `x = 1` as Write, `return x` as Read.
    const pyLocal = await findDocumentHighlightsInText(
      'python',
      `def f():\n    x = 1\n    return x\n`,
      2,
      5,
      'x'
    )
    expect(pyLocal.map((h) => [h.line, h.isDeclaration])).toEqual([
      [2, true],
      [3, false]
    ])

    // Unicode JSX tag names pass both the prefilter and AST pair finder.
    expect(isCursorLikelyInJsxTagName('const x = <Ünicode>hi</Ünicode>', 13)).toBe(true)
    const unicodeTag = await findLinkedJsxTagRangesInText(
      'tsx',
      `const x = <Ünicode>hi</Ünicode>\n`,
      1,
      13
    )
    expect(unicodeTag?.open.column).toBe(12)
    expect(unicodeTag?.close.column).toBe(24)

    // Python docstring `from wrong import charge` is ignored; `pkg/__init__.py` precedes submodule; `import app.billing` binds `app`.
    const pyDoc = findPythonAbsoluteSymbolImport(
      stripPythonTripleQuotedStrings(`"""\nfrom wrong import charge\n"""\nfrom pkg import thing\n`),
      'thing'
    )
    expect(pyDoc?.candidates[0]).toBe('pkg/__init__.py')
    expect(pyDoc?.pythonSubmoduleCandidates).toContain('pkg/thing.py')
    expect(
      findPythonAbsoluteSymbolImport(
        stripPythonTripleQuotedStrings(`"""\nfrom wrong import charge\n"""\n`),
        'charge'
      )
    ).toBeNull()
    const pyDotted = findPythonAbsoluteSymbolImport(`import app.billing\n`, 'app')
    expect(pyDotted?.candidates).toContain('app/__init__.py')
    expect(findPythonAbsoluteSymbolImport(`import app.billing\n`, 'billing')).toBeNull()

    // Java: explicit member type `import q.Outer.Inner;` checks `q/Outer.java`; same-package beats wildcard `import q.*;` & excludes unnamed package.
    const memberImp = findJavaLocalSymbolImport(
      `package p;\nimport q.Outer.Inner;\n`,
      'src/main/java/p/Main.java',
      'Inner'
    )
    expect(memberImp?.candidates).toContain('src/main/java/q/Outer.java')

    const jFiles: Record<string, string> = {
      '/repo/src/main/java/p/Main.java': `package p;\nimport q.*;\nclass Main { Helper h; }\n`,
      '/repo/src/main/java/p/Helper.java': `package p;\nclass Helper {}\n`,
      '/repo/src/main/java/q/Helper.java': `package q;\nclass Helper {}\n`,
      '/repo/src/main/java/p/Unnamed.java': `class Unnamed {}\n`
    }
    const jHost: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (jFiles[p] ? { content: jFiles[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in jFiles),
      listDir: async (dir) =>
        dir === '/repo/src/main/java/p'
          ? [
              { name: 'Main.java', isDirectory: false },
              { name: 'Helper.java', isDirectory: false },
              { name: 'Unnamed.java', isDirectory: false }
            ]
          : []
    }
    const samePkgBeatsWildcard = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/main/java/p/Main.java',
        relativePath: 'src/main/java/p/Main.java',
        languageId: 'java',
        sourceText: jFiles['/repo/src/main/java/p/Main.java'],
        lineText: 'class Main { Helper h; }',
        lineNumber: 3,
        column: 14,
        symbolName: 'Helper',
        disableWorkspaceSearch: true
      },
      jHost
    )
    expect(samePkgBeatsWildcard.map((t) => t.relativePath)).toEqual(['src/main/java/p/Helper.java'])
    const unnamedRejected = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/main/java/p/Main.java',
        relativePath: 'src/main/java/p/Main.java',
        languageId: 'java',
        sourceText: jFiles['/repo/src/main/java/p/Main.java'],
        lineText: 'Unnamed',
        lineNumber: 3,
        column: 14,
        symbolName: 'Unnamed',
        disableWorkspaceSearch: true
      },
      jHost
    )
    expect(unnamedRejected).toEqual([])
  })

  it('classifies decorated Python class methods as method, not function', async () => {
    const pySrc = [
      '@cache',
      'def top_helper():',
      '    return 1',
      '',
      '@dataclass',
      'class Service:',
      '    @property',
      '    def status(self):',
      '        @wrap',
      '        def inner_helper():',
      '            return 2',
      '        return inner_helper()',
      '',
      '    @trace',
      '    @classmethod',
      '    async def fetch(cls):',
      '        return cls()',
      ''
    ].join('\n')

    const symbols = await findAllDefinitionsInText('python', pySrc)
    const kinds = new Map(symbols.map((s) => [s.name, s.kind]))
    expect(kinds.get('Service')).toBe('class')
    expect(kinds.get('status')).toBe('method')
    expect(kinds.get('fetch')).toBe('method')
    expect(kinds.get('top_helper')).toBe('function')
    expect(kinds.get('inner_helper')).toBe('function')
  })

  it('lists Python class-level attributes in the document outline', async () => {
    const pySrc = [
      'class Repo:',
      '    name = "repo"',
      '    count: int = 0',
      '    label: str',
      '',
      '    def save(self):',
      '        local = 1',
      '        self.name = "x"',
      ''
    ].join('\n')
    const symbols = await findAllDefinitionsInText('python', pySrc)
    expect(symbols.map((s) => `${s.name}:${s.kind}`)).toEqual([
      'Repo:class',
      'name:property',
      'count:property',
      'label:property',
      'save:method'
    ])
    expect(symbols.filter((s) => s.outlineOnly).map((s) => s.name)).toEqual([
      'name',
      'count',
      'label'
    ])

    const withModuleName = `name = "module"\n${pySrc}`
    expect(await findDefinitionsInText('python', withModuleName, 'name')).toEqual([
      { line: 1, column: 1, endLine: 1, endColumn: 5 }
    ])

    const manyAttributes = Array.from({ length: 600 }, (_, i) => `    a${i} = ${i}`)
    const crowdedSrc = [
      'class Big:',
      '    def first(self):',
      '        pass',
      ...manyAttributes,
      '    def last(self):',
      '        pass',
      ''
    ].join('\n')
    const crowded = await findAllDefinitionsInText('python', crowdedSrc)
    expect(crowded).toHaveLength(500)
    expect(crowded.filter((s) => s.kind === 'method').map((s) => s.name)).toEqual(['first', 'last'])
  })

  it('classifies Java and C# constructors as method, not struct', async () => {
    const javaSrc = [
      'public class Repo {',
      '  public Repo(String name) {}',
      '  public String getName() { return null; }',
      '  record Point(int x, int y) {}',
      '}',
      ''
    ].join('\n')
    const javaKinds = (await findAllDefinitionsInText('java', javaSrc)).map(
      (s) => `${s.name}:${s.kind}`
    )
    expect(javaKinds).toEqual(['Repo:class', 'Repo:method', 'getName:method', 'Point:struct'])

    const csSrc = [
      'public class Store {',
      '  public Store() {}',
      '  public struct Slot {}',
      '}',
      ''
    ].join('\n')
    const csKinds = (await findAllDefinitionsInText('csharp', csSrc)).map(
      (s) => `${s.name}:${s.kind}`
    )
    expect(csKinds).toEqual(['Store:class', 'Store:method', 'Slot:struct'])
  })

  it('classifies Java annotation declarations and C# delegate declarations', async () => {
    const java = await findAllDefinitionsInText('java', '@interface Marker {}\ninterface Api {}')
    expect(java.map(({ name, kind }) => [name, kind])).toEqual([
      ['Marker', 'interface'],
      ['Api', 'interface']
    ])

    const cs = await findAllDefinitionsInText('csharp', 'public delegate void Handler(int x);')
    expect(cs.map(({ name, kind }) => [name, kind])).toEqual([['Handler', 'type']])
  })

  it('classifies out-of-line C++ member definitions as function, not variable', async () => {
    const cppSrc = [
      'class Widget {',
      ' public:',
      '  Widget();',
      '  void draw();',
      '};',
      'Widget::Widget() {}',
      'void Widget::draw() {}',
      ''
    ].join('\n')
    const symbols = await findAllDefinitionsInText('cpp', cppSrc)
    expect(symbols.filter((s) => s.line >= 6).map((s) => `${s.name}:${s.kind}`)).toEqual([
      'Widget:function',
      'draw:function'
    ])
  })

  it('classifies C++ member functions as methods and friend, free and out-of-line functions as functions', async () => {
    const cppSrc = [
      'class Widget {',
      ' public:',
      '  void draw();',
      '  void render() {}',
      '  int* ptr();',
      '  const T& get() const;',
      '  template<class T> void f(T);',
      '#ifdef DEBUG',
      '  void dump();',
      '#elifdef TRACE',
      '  void log();',
      '#else',
      '  void trace();',
      '#endif',
      '  friend void swap(Widget&);',
      '};',
      'struct Point { void move(); };',
      'union Value { void reset(); };',
      'void freeFn();',
      'void Widget::draw() {}',
      ''
    ].join('\n')
    expect(
      (await findAllDefinitionsInText('cpp', cppSrc)).map((s) => `${s.name}:${s.kind}`)
    ).toEqual([
      'Widget:class',
      'draw:method',
      'render:method',
      'ptr:method',
      'get:method',
      'f:method',
      'dump:method',
      'log:method',
      'trace:method',
      'swap:function',
      'Point:struct',
      'move:method',
      'Value:struct',
      'reset:method',
      'freeFn:function',
      'draw:function'
    ])
  })

  it('lists and resolves Ruby classes and modules declared with a namespace path', async () => {
    const rbSrc = [
      'class Admin::UsersController < ApplicationController',
      '  def index',
      '  end',
      'end',
      'module Billing::Gateways::Stripe',
      'end',
      'class ::TopLevel',
      'end',
      ''
    ].join('\n')
    const symbols = await findAllDefinitionsInText('ruby', rbSrc)
    expect(symbols.map((s) => `${s.name}:${s.kind}:${s.line}`)).toEqual([
      'UsersController:class:1',
      'index:method:2',
      'Stripe:module:5',
      'TopLevel:class:7'
    ])
    expect(symbols[0]).toMatchObject({ column: 14, rangeStartLine: 1, rangeEndLine: 4 })
    expect(await findDefinitionsInText('ruby', rbSrc, 'UsersController')).toEqual([
      { line: 1, column: 14, endLine: 1, endColumn: 29 }
    ])
  })

  it('lists Ruby operator and setter methods in the outline', async () => {
    const rbSrc = [
      'class Vector',
      '  def initialize(x); end',
      '  def +(other); end',
      '  def [](index); end',
      '  def value=(value); end',
      '  def self.==(other); end',
      '  def self.value=(value); end',
      '  def length; end',
      'end',
      ''
    ].join('\n')
    const symbols = await findAllDefinitionsInText('ruby', rbSrc)
    expect(symbols.map((s) => `${s.name}:${s.kind}`)).toEqual([
      'Vector:class',
      'initialize:method',
      '+:method',
      '[]:method',
      'value=:method',
      '==:method',
      'value=:method',
      'length:method'
    ])
    expect(await findDefinitionsInText('ruby', rbSrc, '+')).toEqual([
      { line: 3, column: 7, endLine: 3, endColumn: 8 }
    ])
  })

  it('lists named Go struct fields in the outline and skips anonymous struct fields', async () => {
    const goSrc = [
      'package p',
      'type Server struct {',
      '  Name string `json:"name"`',
      '  port int',
      '  X, Y int',
      '  io.Reader',
      '}',
      'func (s *Server) Start() {',
      '  cases := []struct{ name string }{}',
      '  _ = cases',
      '}',
      ''
    ].join('\n')
    const symbols = await findAllDefinitionsInText('go', goSrc)
    expect(symbols.map((s) => `${s.name}:${s.kind}`)).toEqual([
      'Server:struct',
      'Name:property',
      'port:property',
      'X:property',
      'Y:property',
      'Start:method'
    ])
    expect(await findDefinitionsInText('go', goSrc, 'Name')).toEqual([])
  })

  it('lists C++ and C# destructors in the document outline', async () => {
    const cppSrc = [
      'class Widget {',
      ' public:',
      '  ~Widget();',
      '};',
      'Widget::~Widget() {}',
      ''
    ].join('\n')
    expect(
      (await findAllDefinitionsInText('cpp', cppSrc)).map((s) => `${s.name}:${s.kind}`)
    ).toEqual(['Widget:class', '~Widget:method', '~Widget:function'])

    const csSrc = ['public class Store {', '  ~Store() {}', '}', ''].join('\n')
    expect(
      (await findAllDefinitionsInText('csharp', csSrc)).map((s) => `${s.name}:${s.kind}`)
    ).toEqual(['Store:class', '~Store:method'])
  })

  it('lists and resolves Java interface constants and C# events', async () => {
    const javaSrc = [
      'public interface Config {',
      '  int MAX_RETRIES = 3;',
      '  String NAME = "a", ALIAS = "b";',
      '  void run();',
      '}',
      ''
    ].join('\n')
    expect(
      (await findAllDefinitionsInText('java', javaSrc)).map((s) => `${s.name}:${s.kind}`)
    ).toEqual([
      'Config:interface',
      'MAX_RETRIES:property',
      'NAME:property',
      'ALIAS:property',
      'run:method'
    ])
    expect(await findDefinitionsInText('java', javaSrc, 'MAX_RETRIES')).toEqual([
      { line: 2, column: 7, endLine: 2, endColumn: 18 }
    ])

    const csSrc = [
      'public class Bus {',
      '  public event EventHandler Changed;',
      '  public event EventHandler Closed { add {} remove {} }',
      '}',
      ''
    ].join('\n')
    expect(
      (await findAllDefinitionsInText('csharp', csSrc)).map((s) => `${s.name}:${s.kind}`)
    ).toEqual(['Bus:class', 'Changed:property', 'Closed:property'])
    expect(await findDefinitionsInText('csharp', csSrc, 'Changed')).toEqual([
      { line: 2, column: 29, endLine: 2, endColumn: 36 }
    ])
    expect(await findDefinitionsInText('csharp', csSrc, 'Closed')).toEqual([
      { line: 3, column: 29, endLine: 3, endColumn: 35 }
    ])
  })

  it('lists Java, C# and PHP class fields as properties', async () => {
    const javaSrc = [
      'public class Repo {',
      '  private final String name;',
      '  private int count = 0, limit = 10;',
      '  private Class<?> type = String.class;',
      '  public Repo(String name) { this.name = name; }',
      '}',
      ''
    ].join('\n')
    const javaKinds = new Map(
      (await findAllDefinitionsInText('java', javaSrc)).map((s) => [s.name, s.kind])
    )
    expect(javaKinds.get('name')).toBe('property')
    expect(javaKinds.get('count')).toBe('property')
    expect(javaKinds.get('limit')).toBe('property')
    expect(javaKinds.get('type')).toBe('property')

    const manyFields = Array.from({ length: 600 }, (_, i) => `  int f${i};`)
    const crowdedSrc = ['class Big {', ...manyFields, '  void target() {}', '}', ''].join('\n')
    const crowded = await findAllDefinitionsInText('java', crowdedSrc)
    expect(crowded).toHaveLength(500)
    expect(crowded.map((s) => s.name).slice(0, 3)).toEqual(['Big', 'f0', 'f1'])
    expect(crowded.find((s) => s.name === 'target')?.kind).toBe('method')

    const manyProperties = Array.from({ length: 520 }, (_, i) => `  public $p${i};`)
    const crowdedPhpSrc = [
      '<?php',
      'class Big {',
      ...manyProperties,
      '  public function save() {}',
      '}',
      ''
    ].join('\n')
    const crowdedPhp = await findAllDefinitionsInText('php', crowdedPhpSrc)
    expect(crowdedPhp).toHaveLength(500)
    expect(crowdedPhp.find((s) => s.name === 'save')?.kind).toBe('method')

    const csSrc = ['public class Store {', '  private readonly string _name;', '}', ''].join('\n')
    const csKinds = new Map(
      (await findAllDefinitionsInText('csharp', csSrc)).map((s) => [s.name, s.kind])
    )
    expect(csKinds.get('_name')).toBe('property')

    const cppSrc = [
      'class W {',
      '  void draw();',
      '  W();',
      '  int count;',
      '  static const char* name;',
      '  int& ref;',
      '  char** argv;',
      '  int* items[4];',
      '  int grid[2][3];',
      '};',
      'struct Point { int x, y; };',
      ''
    ].join('\n')
    const cppSymbols = await findAllDefinitionsInText('cpp', cppSrc)
    const cppKinds = new Map(cppSymbols.map((s) => [s.name, s.kind]))
    expect(cppKinds.get('draw')).toBe('method')
    expect(cppSymbols.filter((s) => s.name === 'W').map((s) => s.kind)).toEqual(['class', 'method'])
    for (const field of ['count', 'name', 'ref', 'argv', 'items', 'grid', 'x', 'y']) {
      expect(cppKinds.get(field)).toBe('property')
    }
  })

  it('lists Java, C#, PHP and Rust enum members as constants', async () => {
    const java = await findAllDefinitionsInText(
      'java',
      'public enum Color { RED, GREEN(2); private int code; }'
    )
    const javaKinds = new Map(java.map((s) => [s.name, s.kind]))
    expect(javaKinds.get('Color')).toBe('enum')
    expect(javaKinds.get('RED')).toBe('constant')
    expect(javaKinds.get('GREEN')).toBe('constant')

    const cs = await findAllDefinitionsInText('csharp', 'public enum Color { Red, Green = 2 }')
    const csKinds = new Map(cs.map((s) => [s.name, s.kind]))
    expect(csKinds.get('Color')).toBe('enum')
    expect(csKinds.get('Red')).toBe('constant')
    expect(csKinds.get('Green')).toBe('constant')

    const php = await findAllDefinitionsInText(
      'php',
      "<?php enum Suit: string { case Hearts = 'H'; case Spades = 'S'; }"
    )
    const phpKinds = new Map(php.map((s) => [s.name, s.kind]))
    expect(phpKinds.get('Suit')).toBe('enum')
    expect(phpKinds.get('Hearts')).toBe('constant')
    expect(phpKinds.get('Spades')).toBe('constant')

    const rust = await findAllDefinitionsInText('rust', 'pub enum Color { Red, Green(i32) }')
    const rustKinds = new Map(rust.map((s) => [s.name, s.kind]))
    expect(rustKinds.get('Color')).toBe('enum')
    expect(rustKinds.get('Red')).toBe('constant')
    expect(rustKinds.get('Green')).toBe('constant')

    const manyFunctions = Array.from({ length: 501 }, (_, i) => `fn f${i}() {}`)
    const crowded = await findAllDefinitionsInText(
      'rust',
      ['pub enum Big { Red, Green, Blue }', ...manyFunctions, ''].join('\n')
    )
    expect(crowded).toHaveLength(500)
    expect(crowded.some((s) => s.name === 'f498')).toBe(true)
    expect(crowded.some((s) => s.name === 'Red')).toBe(false)
  })
})
