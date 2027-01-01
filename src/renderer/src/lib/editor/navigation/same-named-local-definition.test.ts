import { expect, it } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions
} from './symbol-definition-resolver'

// A scope mistake gives no error: F12 just opens another variable.
it('opens the visible one of several same-named local definitions', async () => {
  // `|` marks the click and `^` each expected target.
  const typescript = [
    'function run() {\n  if (a) {\n    const ^out = 1\n    use(|out)\n  } else {\n    const out = 2\n  }\n}',
    'function run() {\n  if (a) {\n    const out = 1\n  } else {\n    const ^out = 2\n    use(|out)\n  }\n}',
    'function run() {\n  if (a) {\n    const { out } = one\n  }\n  const { ^|out } = two\n}',
    'const out = 1\nfunction run() {\n  const ^out = 2\n  use({ |out })\n}',
    'const ^out = 1\nfunction run() {\n  if (|out) {\n    const out = 2\n  }\n}',
    'function run() {\n  const ^out = 1\n  if (a) {\n    let out = 2\n  }\n  return () => |out\n}',
    'function run() {\n  if (a) {\n    var ^out = 1\n  } else {\n    var ^out = 2\n  }\n  use(|out)\n}',
    'function run() {\n  for (const out of all) {\n    use(out)\n  }\n  {\n    const ^out = 1\n    use(|out)\n  }\n}',
    'type ^out = string\nconst ^out = 1\nfunction run() {\n  use(|out)\n  if (a) {\n    const out = 2\n  }\n}',
    'function run() {\n  if (a) {\n    const ^out = 1\n  }\n  use(|out)\n}',
    'class A {\n  out = 1\n  run() {\n    const ^|out = this.out\n  }\n}',
    'class A {\n  ^out = 1\n  run() {\n    const { |out } = this\n  }\n}\nfunction run() {\n  const out = 2\n}',
    'namespace A {\n  export const ^out = 1\n}\nnamespace A {\n  use(|out)\n}\nclass B {\n  out() {}\n}',
    'class A {\n  out = 1\n}\nfunction run() {\n  const ^out = 2\n  use(|out)\n}\nconst out = 3',
    'namespace ^out {\n  export type B = 1\n}\nfunction run() {\n  const ^out = 2\n  const b: |out.B = 1\n}',
    'namespace A {\n  export const ^out = 1\n}\nconst ^out = 2\nnamespace A {\n  use(|out)\n}',
    'const ^out = 1\nfunction run() {\n  const ^out = 2\n  use(|out)\n}\nconst = ('
  ]
  const javascript = [
    'const ^out = 1\nfunction run() {\n  if (a) {\n    function ^out() {}\n  }\n  |out()\n}',
    'function run() {\n  if (a) {\n    function ^out() {}\n    |out()\n  } else {\n    function out() {}\n  }\n}'
  ]
  const python = [
    'class A:\n    def ^|out(self): ...\n\nclass B:\n    def out(self): ...\n',
    'def run():\n    def ^out(): ...\n    |out()\n\ndef out(): ...\n',
    'def ^out(f): ...\n\nclass A:\n    @|out\n    def ^out(self): ...\n',
    'def ^out(): ...\n\nclass A:\n    if a:\n        def ^out(self): ...\n    |out\n',
    'if a:\n    def ^out(): ...\nelse:\n    def ^out(): ...\n|out()\n',
    'def ^out(): ...\n\nclass A:\n    def ^out(): ...\n    del out\n    |out()\n',
    'def run():\n    def ^out(): ...\n    def inner():\n        nonlocal out\n        def ^out(): ...\n        |out()\n'
  ]
  const csharp = [
    'class A { void M(int limit) { Func<object, int> f = obj => obj is int limit ? |limit : 0; } }',
    'class A { void M(int ^limit) { Func<int> f = () => { Func<object, int> g = o => o is int limit ? limit : 0; return |limit; }; } }',
    'int limit = 1;\n#if DEBUG\nclass A : |limit {}\n#endif\nclass ^limit {}',
    'int ^limit=1;\n#if DEBUG\nUse(|limit);\n#endif',
    'class RuleAttribute : System.Attribute { public int ^limit; } class A { void M(int limit) { [Rule(|limit = 1)] void Local() {} } }',
    'class A { int limit; int[] a; int this[int ^limit] => a[|limit]; }',
    'class A { int limit; int M(int n) { switch (n) { case 0: int ^limit = 2; return limit; default: |limit = 3; return limit; } } }',
    'class A { int limit; int M() {\n#if DEBUG\nint ^limit = 1;\nreturn |limit;\n#else\nreturn 2;\n#endif\n} }',
    'class A { int ^limit; int M() {\n#if DEBUG\nint limit = 1;\nreturn limit;\n#else\nreturn |limit;\n#endif\n} }',
    'class Quota { int limit; Quota(int ^limit) { this.limit = |limit; } }',
    'class Quota { int ^limit; Quota(int limit) { this.|limit = limit; } }',
    'class A { int limit; int Read() { int ^limit = 4; return |limit; } }',
    'class A { int ^limit; void Run() { if (ok) { int limit = 1; } Use(|limit); } }',
    'class A { int ^limit; void Run(int limit) { Use(|limit: limit); } }',
    'class A { int ^limit; A Copy(int limit) => new A { |limit = limit }; }',
    'class A { int limit; int Read(int ^limit) => |limit; }',
    'class A { int ^limit; bool Match(int limit, A obj) => obj is { |limit: 1 }; }',
    'class ^limit {} class A { limit Copy(limit limit, object obj) => obj as |limit; }',
    'class A { int limit; void Run() { items.Select(^limit => |limit + 1); } }',
    'class A { int limit; void Run() { foreach (int ^limit in items) Use(|limit); } }',
    'class A { int ^limit; void Run() { foreach (int limit in items) {} Use(|limit); } }',
    'class A { int limit; void Run() { int ^limit = 2, count = |limit; } }',
    'class A { int limit; void Run() { for (int ^limit = 0; |limit < 4; limit++) {} } }',
    'class A { int limit; void Run() { try {} catch (Exception ^limit) { Log(|limit); } } }',
    'class A { int limit; void Run(int ^limit) { int Get() => |limit; } }',
    'class A { const int limit = 1; bool M(object o) { const int ^limit = 2; return o is |limit + 1; } }',
    'class ^limit {} class A { bool Match(int limit, object obj) => obj is |limit(1, 2) && true; }',
    'class ^limit {} class A { bool M(object o, bool b) { const int limit = 2; return o is |limit && b; } }',
    'class ^limit {} class A { int M(int limit, object o, bool b) => o is |limit && b ? 1 : 2; }'
  ]
  const php = [
    '<?php function greet(^$name) { return function () use (|$name) { return $name; }; }',
    '<?php function greet(^$name) { return function () use (&$name) { return |$name; }; }',
    '<?php function greet(^$name) { return function () use ($name) { return function () use ($name) { return |$name; }; }; }',
    '<?php function greet($name) { return function () use ($other) { return |$name; }; }',
    '<?php function greet($name) { return function () { return function () use (|$name) {}; }; }'
  ]
  const actual: string[] = []
  const expected: string[] = []
  for (const marked of [...typescript, ...javascript, ...python, ...csharp, ...php]) {
    const [languageId, extension] = python.includes(marked)
      ? ['python', 'py']
      : javascript.includes(marked)
        ? ['javascript', 'js']
        : csharp.includes(marked)
          ? ['csharp', 'cs']
          : php.includes(marked)
            ? ['php', 'php']
            : ['typescript', 'ts']
    const before = marked.slice(0, marked.indexOf('|')).replaceAll('^', '').split('\n')
    const sourceText = marked.replace(/[|^]/g, '')
    const filePath = `/repo/a.${extension}`
    clearDefinitionResolutionCache()
    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath,
        relativePath: filePath.slice('/repo/'.length),
        languageId,
        sourceText,
        lineText: sourceText.split('\n')[before.length - 1],
        lineNumber: before.length,
        column: before.at(-1)!.length + 1,
        symbolName: languageId === 'csharp' ? 'limit' : languageId === 'php' ? '$name' : 'out'
      },
      {
        searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
        readFile: async () => null,
        pathsExist: async (paths) => paths.map(() => false)
      }
    )
    const lines = marked.replace('|', '').split('\n')
    const wanted = lines.flatMap((text, index) =>
      text.includes('^') ? [`${index + 1}:${text.indexOf('^') + 1}`] : []
    )
    actual.push(`${marked}\n=> ${targets.map((t) => `${t.line}:${t.column}`).join()}`)
    expected.push(`${marked}\n=> ${wanted.join()}`)
  }
  expect(actual).toEqual(expected)
})
