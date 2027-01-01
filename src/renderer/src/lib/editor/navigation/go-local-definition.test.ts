import { expect, it } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions
} from './symbol-definition-resolver'

// Go declares names in many forms, and a scope mistake gives no error: F12 just opens the wrong file.
it('opens the Go parameter or local variable a name means, not a same-named one elsewhere', async () => {
  const other = 'package other\nvar opts = 1\n'
  // `|` marks the click and `^` the expected target; without `^` the other file is right.
  const cases = [
    'func run(^opts Options) {\n\tuse(|opts.x)\n}',
    'func run() {\n\t^opts := 1\n\tuse(|opts)\n}',
    'func a() {\n\tvar opts int\n}\nfunc b(^opts int) {\n\tuse(|opts)\n}',
    'func run() (^opts error) {\n\tn, opts := f()\n\tuse(n, |opts)\n}',
    'func run() {\n\t^opts := f()\n\tn, |opts := f()\n}',
    'func run(opts int) {\n\tif ^opts := f(); |opts > 0 {}\n}',
    'func run(^opts int) {\n\tif opts := |opts.x; opts > 0 {}\n}',
    'func run(opts []int) {\n\tfor _, ^opts := range opts {\n\t\tuse(|opts)\n\t}\n}',
    'func run(^opts []int) {\n\tfor _, opts := range |opts {}\n}',
    'func run() {\n\tvar ^opts int\n\tfor opts = range all {\n\t\tuse(|opts)\n\t}\n}',
    'func run(p any) {\n\tswitch ^opts := p.(type) {\n\tcase int:\n\t\tuse(|opts)\n\t}\n}',
    'func run() {\n\tselect {\n\tcase ^opts := <-all:\n\t\tuse(|opts)\n\t}\n}',
    'func run[^opts any](p |opts) {}',
    'func run[S ~[]|opts, ^opts any](s S) {}',
    'func run[^opts interface{ Equal(|opts) bool }](x opts) {}',
    'func run(^|opts int) {}',
    'func run(^opts string) {\n\tuse(map[string]int{|opts: 1})\n}',
    'func run(opts string) {\n\tuse(Config{|opts: 1})\n}',
    'func run(opts |opts) {}',
    'func run(opts int) {}\n\nvar x = |opts',
    'var (\n\t^opts = 1\n\tmore = |opts\n)',
    'func run(opts int) {\n\topts.|opts()\n}',
    'import "repo/other"\nfunc run[opts any](p other.|opts) {}',
    'func run(opts any) {\n\tswitch ^|opts := opts.(type) {\n\t}\n}',
    'func run(^opts any) {\n\tswitch opts := |opts.(type) {\n\t}\n}',
    'func run() (^opts error) {\nretry:\n\tn, opts := f()\n\tuse(n, |opts)\n}',
    'func run() {\n\tvar ^opts int\nretry:\n\tn, |opts := f()\n}',
    'func run() (^opts error) {\nretry:\n\tn, |opts := f()\n}',
    'func run() {\n\tswitch opts := f(); ^|opts := opts.(type) {\n\t}\n}',
    'func run() {\n\tswitch opts := f(); ^opts := opts.(type) {\n\tcase int:\n\t\tuse(|opts)\n\t}\n}',
    'func run() {\n\tswitch ^opts := f(); opts := |opts.(type) {\n\t}\n}',
    'type ^opts int\n\nfunc run(p any) {\n\tswitch opts := p.(type) {\n\tcase |opts:\n\t}\n}',
    'func run(p any) {\n\tswitch ^opts := p.(type) {\n\tcase int:\n\t\tn, |opts := f()\n\t}\n}',
    'func run() {\n\tselect {\n\tcase ^opts := <-all:\n\t\tn, opts := f()\n\t\tuse(n, |opts)\n\t}\n}',
    'func run(p any) {\n\tswitch opts := p.(type) {\n\tcase int:\n\t\t{\n\t\t\t^opts := 1\n\t\t\tuse(|opts)\n\t\t}\n\t}\n}',
    'func run(opts int) {\n\tswitch n {\n\tcase opts:\n\t\t^opts := 1\n\t\tuse(|opts)\n\t}\n}',
    'func run() {\n\tselect {\n\tcase opts := <-all:\n\t\tif n, ^opts := f(); |opts > n {}\n\t}\n}'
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
    clearDefinitionResolutionCache()
    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/a.go',
        relativePath: 'a.go',
        languageId: 'go',
        sourceText,
        lineText: sourceText.split('\n')[click.line - 1],
        lineNumber: click.line,
        column: click.column,
        symbolName: 'opts'
      },
      {
        searchFiles: async () => ({
          files: [{ filePath: '/repo/other.go', relativePath: 'other.go', matches: [] }],
          totalMatches: 1,
          truncated: false
        }),
        readFile: async () => ({ content: other }),
        pathsExist: async (paths) => paths.map(() => false)
      }
    )
    const opened = targets.map((t) =>
      t.relativePath === 'a.go' ? `${t.line}:${t.column}` : t.relativePath
    )
    actual.push(`${marked}\n=> ${opened.join()}`)
    expected.push(
      `${marked}\n=> ${marked.includes('^') ? `${target.line}:${target.column}` : 'other.go'}`
    )
  }
  expect(actual).toEqual(expected)
})
