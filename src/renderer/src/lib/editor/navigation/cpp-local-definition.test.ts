import { expect, it } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions
} from './symbol-definition-resolver'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'

// A C parameter often shares its name with a field or function, and a scope mistake gives no error: F12 just opens the wrong line.
it('opens the C or C++ parameter or local variable a name means, not a same-named one elsewhere', async () => {
  const other = 'void opts() {}\n'
  // `|` marks the click and `^` the expected target; without `^` the other file is right.
  const cases = [
    'int run(int ^opts) { return |opts; }',
    'int run(struct Options *^opts) { return |opts->size; }',
    'int run(struct Options *opts) { return other->|opts; }',
    'int run(int opts) { return ns::|opts; }',
    'int run(int opts) { return ns::|opts<int>(); }',
    'void run(void (*^opts)(int)) { |opts(1); }',
    'void run(int ^opts, int more = |opts);',
    'void a() { int opts = 1; } void b() { use(|opts); }',
    'void run() { struct Options *^opts = malloc(sizeof *|opts); }',
    'void run(int ^opts) { int more = |opts, opts2 = 1; }',
    'void run(int ^opts) { { int opts = 1; } use(|opts); }',
    'void run(int opts) { { int ^opts = 1; use(|opts); } }',
    'void run() { char ^opts[9]; use(sizeof(|opts)); }',
    'void run() {\n#ifdef FAST\n  int ^opts = 1;\n#endif\n  use(|opts);\n}',
    'void run() {\n#ifdef FAST\n  int opts = 1;\n#else\n  use(|opts);\n#endif\n}',
    'void run(int x) { switch (x) { case 1: {} int ^opts; break; default: |opts = 2; } }',
    'void run() { for (int ^opts = 0; |opts < 9; opts++) {} }',
    'void run(int ^opts) { for (int opts = 0; opts < 9; opts++) {} use(|opts); }',
    'void run(int ^opts) { FOREACH(item, list) { use(|opts); } }',
    'void run() { for (auto &^opts : all) use(|opts); }',
    'void run(List ^opts) { for (auto opts : |opts) {} }',
    'void run() { if (auto ^opts = find()) {} else { use(|opts); } }',
    'void run() { if (int ^opts = 1; |opts > 0) {} }',
    'void run() { try {} catch (const Failure &^opts) { use(|opts); } }',
    'void run() { all([](int ^opts) { return |opts; }); }',
    'void run(int ^opts) { all([opts = |opts] {}); }',
    'void run(int opts) { all([^opts = 1] { return |opts; }); }',
    'void run() { auto [^opts, more] = load(); use(|opts); }',
    'void run() { Lock ^opts(mutex); use(|opts); }',
    'void run(int x |opts) {}',
    'void run(char *x |opts) {}',
    'void run(long x |opts) {}',
    'void run(char |opts *, int x) {}',
    'void run() {\n  STATIC |opts x = 1;\n}',
    'void run() {\n  int ^opts;\n  BEGIN\n  opts = read();\n  use(|opts);\n}',
    'void run() {\n  BEGIN\n  |opts(1);\n}',
    'void run(int ^opts) { Stream in(argv[|opts]); }',
    'struct A { int opts; A(int ^opts) : opts(|opts) {} };',
    'struct A { int opts; A(int ^opts) { this->opts = |opts; } };',
    'struct A { int opts; int get() { return |opts; } };',
    'auto run(int ^opts) -> decltype(|opts) { return 1; }',
    'class API A { int opts; int get() { return |opts; } };',
    'struct ^opts {}; void run() { int opts; ::opts x; x.~|opts(); }',
    'void run(int ^opts) { { int opts[|opts]; } }',
    'void run() { int |^opts[9]; }',
    'void run(int opts) { { using ^opts = int; |opts x; } }',
    'void run(int opts) { auto f = []<int ^opts>() { return |opts; }; }',
    'void run(int ^opts) { auto f = [x = |opts]<int opts>() {}; }'
  ]
  const positionOf = (text: string, mark: string) => {
    const lines = text.slice(0, text.indexOf(mark)).split('\n')
    return { line: lines.length, column: lines.at(-1)!.length + 1 }
  }
  const actual: string[] = []
  const expected: string[] = []
  for (const marked of cases) {
    const click = positionOf(marked.replace('^', ''), '|')
    const target = positionOf(marked.replace('|', ''), '^')
    const sourceText = marked.replace(/[|^]/g, '')
    const lineText = sourceText.split('\n')[click.line - 1]
    clearDefinitionResolutionCache()
    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/a.cpp',
        relativePath: 'a.cpp',
        languageId: 'cpp',
        sourceText,
        lineText,
        lineNumber: click.line,
        column: click.column,
        symbolName: /^\w+/.exec(lineText.slice(click.column - 1))![0]
      },
      {
        searchFiles: async () => ({
          files: [{ filePath: '/repo/other.cpp', relativePath: 'other.cpp', matches: [] }],
          totalMatches: 1,
          truncated: false
        }),
        readFile: async () => ({ content: other }),
        pathsExist: async (paths) => paths.map(() => false)
      }
    )
    const opened = targets.map((t) =>
      t.relativePath === 'a.cpp' ? `${t.line}:${t.column}` : t.relativePath
    )
    actual.push(`${marked}\n=> ${opened.join()}`)
    expected.push(
      `${marked}\n=> ${marked.includes('^') ? `${target.line}:${target.column}` : 'other.cpp'}`
    )
  }
  expect(actual).toEqual(expected)
})

it('lists C and C++ structs, classes and enums only where they have a body', async () => {
  const symbols = await findAllDefinitionsInText(
    'cpp',
    [
      'struct foo { int x; };',
      'class Bar {};',
      'enum color { RED };',
      'struct foo *make(class Bar *bar, enum color c);',
      ''
    ].join('\n')
  )
  expect(symbols.map((s) => `${s.line}:${s.name}`)).toEqual([
    '1:foo',
    '1:x',
    '2:Bar',
    '3:color',
    '3:RED',
    '4:make'
  ])
})
