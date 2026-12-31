import { expect, it } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions
} from './symbol-definition-resolver'

// A Java parameter often shares its name with a field, and a scope mistake gives no error: F12 just opens the wrong line.
it('opens the Java parameter or local variable a name means, not a same-named one elsewhere', async () => {
  const other = 'class Other { static int opts = 1; }\n'
  // `|` marks the click and `^` the expected target; without `^` the other file is right.
  const cases = [
    'class A { void run(Options ^opts) { use(|opts.x); } }',
    'class A { Options ^opts; void run(Options opts) { this.|opts = opts; } }',
    'class A { Options opts; A(Options ^opts) { this.opts = |opts; } }',
    'class A { Options ^opts; void a() { int opts = 1; } void b() { use(|opts); } }',
    'class A { void run(int opts) { |opts(); } }',
    'class A { void run(int opts) { use(x.|opts); } }',
    'class A { void run(int opts) { use(Other::|opts); } }',
    'class A { void run(int opts) { use(|opts::new); } }',
    'class A { void run(int ^opts) { use(|opts::trim); } }',
    'class A { void run(int opts) { @Ann(|opts = 1) int x = 1; } }',
    'class A { void run(int opts) { |opts: while (true) { break opts; } } }',
    'class A { void run() { int ^opts = 1, more = |opts; } }',
    'class A { void run() { { int opts = 1; } int ^opts = 2; use(|opts); } }',
    'class A { void run() { for (int ^opts = 0; |opts < 9; opts++) {} } }',
    'class A { int ^opts; void run() { for (int x = |opts, opts = 0; x < 1; x++) {} } }',
    'class A { void run() { for (var ^opts : all) use(|opts); } }',
    'class A { void run() { all.map(^opts -> |opts + 1); } }',
    'class A { void run() { all.map((a, ^opts) -> |opts + a); } }',
    'class A { void run(String... ^opts) { use(|opts); } }',
    'class A { void run() { try (var ^opts = open(); var b = wrap(|opts)) {} } }',
    'class A { Options ^opts; void run() { try (var opts = open()) {} finally { use(|opts); } } }',
    'class A { void run() { try {} catch (Failure ^opts) { use(|opts); } } }',
    'class A { void run(int x) { switch (x) { case 1: int ^opts; break; default: |opts = 2; } } }',
    'class A { void run(int opts) { switch (x) { case |opts: break; } } }',
    'class A { void run(int x) { final int ^opts = 1; switch (x) { case |opts: break; } } }',
    'class A { void run(Object x) { switch (x) { case Box(var ^opts) when |opts > 1 -> {} default -> {} } } }',
    'class A { void run(Object x) { if (x instanceof Box ^opts && |opts.y()) {} } }',
    'class A { void run(Object x) { if (!(x instanceof Box ^opts)) { return; } use(|opts); } }',
    'class A { int opts; void run(Object x) { if (!(x instanceof Box ^opts)) synchronized (this) { return; } use(|opts); } }',
    'class A { Box ^opts; void run(Object x) { if (x instanceof Box opts) { return; } use(|opts); } }',
    'class A { Box ^opts; void run(Object x) { if (x instanceof Box opts) {} else { use(|opts); } } }',
    'class A { Box ^opts; void run(Object x) { while (!(x instanceof Box opts)) { break; } use(|opts); } }',
    'class A { void run(int ^opts) { new B() { void go() { use(|opts); } }; } }',
    'class A { void run(int opts) { new B() { int ^opts; void go() { use(|opts); } }; } }',
    'class A { void run(int opts) { new B() { void go() { use(|opts); } }; } class B { int ^opts; } }',
    'class A { void run(int opts) { new B() { void go() { use(|opts); } }; } class B extends C {} class C { int ^opts; } }',
    'class A { void run(int opts) { class B implements I { void go() { use(|opts); } } } } interface I extends J {} interface J { int ^opts = 1; }',
    'class A { void run(int opts) { new B <String>() { void go() { use(|opts); } }; } class B<T> { int ^opts; } }',
    'class A { void run(int ^opts) { new B() { void go() { use(|opts); } }; } class B extends C { private int opts; } class C { int opts; } }',
    'record A(int ^opts) { A { check(|opts); } }'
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
        filePath: '/repo/A.java',
        relativePath: 'A.java',
        languageId: 'java',
        sourceText,
        lineText,
        lineNumber: click.line,
        column: click.column,
        symbolName: /^\w+/.exec(lineText.slice(click.column - 1))![0]
      },
      {
        searchFiles: async () => ({
          files: [{ filePath: '/repo/Other.java', relativePath: 'Other.java', matches: [] }],
          totalMatches: 1,
          truncated: false
        }),
        readFile: async () => ({ content: other }),
        pathsExist: async (paths) => paths.map(() => false)
      }
    )
    const opened = targets.map((t) =>
      t.relativePath === 'A.java' ? `${t.line}:${t.column}` : t.relativePath
    )
    actual.push(`${marked}\n=> ${opened.join()}`)
    expected.push(
      `${marked}\n=> ${marked.includes('^') ? `${target.line}:${target.column}` : 'Other.java'}`
    )
  }
  expect(actual).toEqual(expected)
})
