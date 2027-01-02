import { expect, it } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions
} from './symbol-definition-resolver'

// Rust reuses names all the time (`let x = x.trim()`), and a scope mistake gives no error: F12 just opens the wrong line.
it('opens the Rust declaration in scope, not a same-named one elsewhere', async () => {
  const other = 'pub fn opts() {}\npub struct Opts;\n'
  // `|` marks the click and `^` each expected target; without `^` the other file is right. `¦` is the `|` of a closure.
  const cases = [
    'fn run(^opts: Opts) {\n    |opts.x();\n}',
    'fn run(opts: &str) {\n    let ^opts = opts.trim();\n    use_it(|opts);\n}',
    'fn run(^opts: &str) {\n    let opts = |opts.trim();\n}',
    'fn run(^opts: u8) {\n    { let opts = 1; }\n    |opts\n}',
    'fn run(^opts: Option<u8>) {\n    if let Some(opts) = opts { opts } else { |opts }\n}',
    'fn run(opts: Option<u8>) {\n    if let Some(^opts) = opts && |opts > 1 {}\n}',
    'fn run(^opts: Option<u8>) {\n    let Some(opts) = opts else { return |opts };\n}',
    'fn run(opts: Option<u8>) {\n    match opts { Some(^opts) if |opts > 1 => {} _ => {} }\n}',
    'fn run(opts: Vec<u8>) {\n    for (_, ^opts) in opts.iter() { |opts; }\n}',
    'fn run(opts: Vec<u8>) {\n    all.map(¦^opts¦ |opts + 1);\n}',
    'fn run(^opts: u8) {\n    println!("{}", |opts);\n}',
    'fn run(opts: Vec<u8>) {\n    assert!(opts.iter().all(¦^opts¦ |opts > 0));\n}',
    'fn run(^opts: u8) {\n    check!(¦opts¦ opts + 1, |opts);\n}',
    'fn run(^opts: u8) {\n    check!(a ¦ opts ¦ b, |opts);\n}',
    'fn run(opts: u8) {\n    assert!(all.all(move ¦(a, &^opts)¦ |opts > a));\n}',
    'fn run() {\n    check!(¦opts: &|Opts¦ opts.x);\n}',
    'fn run() {\n    check!(¦|Opts { x }¦ x);\n}',
    'fn run(^opts: u8) {\n    check!(a as u8 ¦ opts ¦ b, |opts);\n}',
    'fn run(^opts: u8) -> Config {\n    Config { |opts }\n}',
    'fn run(^opts: u8) {\n    use crate::opts::Other;\n    |opts\n}',
    'fn run(opts: u8) {\n    fn inner() { |opts }\n}',
    'fn run(opts: u8) {\n    Config { |opts: 1 };\n    opts\n}',
    'fn run(opts: u8) {\n    println!("{}", self.|opts);\n}',
    'fn run(opts: u8) {\n    |opts::load();\n}',
    'fn run(opts: u8) {\n    { const ^opts: u8 = 1; |opts }\n}',
    'fn run(opts: u8) {\n    use m::{αopts, opts};\n    |opts();\n}',
    'fn run(^opts: u8) {\n    use m::αopts;\n    |opts\n}',
    'fn run(^opts: u8) {\n    type opts = u8;\n    |opts\n}',
    'fn run(opts: u8) {\n    let ^r#opts = 2;\n    |opts\n}',
    'fn run(^opts: u8) {\n    r#|opts\n}',
    'type ^opts = i32;\nfn run() {\n    check!(¦x: |opts¦ x > 0);\n}',
    'fn run(^opts: u8) {\n    check!(¦x: Vec<Vec<u8>>, y: Map<u8, opts>¦ |opts + x);\n}',
    'fn run(opts: u8) {\n    check!(¦x: Map<u8, Vec<u8>>, ^opts: u8¦ |opts + x);\n}',
    'async fn run(^opts: u8) {\n    check!(value.await ¦ opts ¦ |opts);\n}',
    'trait Other { type Item; }\ntrait Store {\n    type ^Item: Clone;\n    fn get(&self) -> Self::|Item;\n}',
    'trait Store {\n    #[cfg(any())]\n    type ^Item: Clone;\n    #[cfg(all())]\n    type ^Item: Copy;\n    fn get(&self) -> Self::|Item;\n}',
    'trait Store { type Opts; fn get<T: Other>(&self) -> T::|Opts; }'
  ]
  const endOf = (text: string) => {
    const lines = text.split('\n')
    return { line: lines.length, column: lines.at(-1)!.length + 1 }
  }
  const actual: string[] = []
  const expected: string[] = []
  for (const marked of cases) {
    const click = endOf(marked.replaceAll('^', '').split('|')[0])
    const beforeTargets = marked.replace('|', '').split('^').slice(0, -1)
    const wanted = beforeTargets.map((_, i) => endOf(beforeTargets.slice(0, i + 1).join('')))
    const sourceText = marked.replace(/[|^]/g, '').replaceAll('¦', '|')
    const lineText = sourceText.split('\n')[click.line - 1]
    clearDefinitionResolutionCache()
    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/a.rs',
        relativePath: 'a.rs',
        languageId: 'rust',
        sourceText,
        lineText,
        lineNumber: click.line,
        column: click.column,
        symbolName: /^\w+/.exec(lineText.slice(click.column - 1))![0]
      },
      {
        searchFiles: async () => ({
          files: [{ filePath: '/repo/other.rs', relativePath: 'other.rs', matches: [] }],
          totalMatches: 1,
          truncated: false
        }),
        readFile: async () => ({ content: other }),
        pathsExist: async (paths) => paths.map(() => false)
      }
    )
    const opened = targets.map((t) =>
      t.relativePath === 'a.rs' ? `${t.line}:${t.column}` : t.relativePath
    )
    actual.push(`${marked}\n=> ${opened.join()}`)
    expected.push(
      `${marked}\n=> ${wanted.map((t) => `${t.line}:${t.column}`).join() || 'other.rs'}`
    )
  }
  expect(actual).toEqual(expected)
})
