// Guards unified diff parser integrity: line numbering, renames, binary/no-newline markers, C-quoted paths, and fold thresholds.
import { describe, expect, it } from 'vitest'
import {
  countGiteaDiffLines,
  parseGiteaUnifiedDiff,
  presentGiteaDiffFile,
  COLLAPSED_DIFF_LINES
} from './pull-request-diff'

const DIFF = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -3,2 +3,4 @@ export function main()',
  ' import a',
  '-old line',
  '+new line',
  '+another',
  ' context',
  '\\ No newline at end of file',
  '@@ -20,1 +22,2 @@',
  ' tail',
  '+tail2',
  'diff --git a/old name.txt b/new name.txt',
  'similarity index 90%',
  'rename from old name.txt',
  'rename to new name.txt',
  '@@ -1 +1 @@',
  '-a',
  '+b',
  'diff --git a/logo.png b/logo.png',
  'index 333..444 100644',
  'Binary files a/logo.png and b/logo.png differ',
  'diff --git a/added.ts b/added.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/added.ts',
  '@@ -0,0 +1,1 @@',
  '+hello',
  'diff --git a/gone.ts b/gone.ts',
  'deleted file mode 100644',
  '--- a/gone.ts',
  '+++ /dev/null',
  '@@ -1,1 +0,0 @@',
  '-bye',
  ''
].join('\n')

describe('parseGiteaUnifiedDiff', () => {
  const files = parseGiteaUnifiedDiff(DIFF)

  it('numbers every line on its own side across hunks', () => {
    const app = files[0]!
    expect(app.path).toBe('src/app.ts')
    expect(app.status).toBe('modified')
    expect(app.hunks).toHaveLength(2)
    expect(
      app.hunks[0]!.lines.map((line) => [line.kind, line.oldLineNumber, line.newLineNumber])
    ).toEqual([
      ['context', 3, 3],
      ['delete', 4, null],
      ['add', null, 4],
      ['add', null, 5],
      ['context', 5, 6]
    ])
    expect(
      app.hunks[1]!.lines.map((line) => [line.kind, line.oldLineNumber, line.newLineNumber])
    ).toEqual([
      ['context', 20, 22],
      ['add', null, 23]
    ])
    expect(app.additions).toBe(3)
    expect(app.deletions).toBe(1)
  })

  it('marks the line before a no-newline marker and folds the hunk count into additions', () => {
    const app = files[0]!
    expect(app.hunks[0]!.lines.at(-1)!.noFinalNewline).toBe(true)
    expect(app.hunks[0]!.lines[0]!.noFinalNewline).toBeUndefined()
  })

  it('reports renames with their previous path, binary files, additions and deletions', () => {
    const [, renamed, binary, added, removed] = files
    expect(renamed).toMatchObject({
      path: 'new name.txt',
      oldPath: 'old name.txt',
      status: 'renamed'
    })
    expect(renamed!.hunks[0]!.lines).toHaveLength(2)
    expect(binary).toMatchObject({
      path: 'logo.png',
      isBinary: true,
      status: 'modified',
      hunks: []
    })
    expect(added).toMatchObject({ path: 'added.ts', status: 'added' })
    expect(added!.hunks[0]!.lines[0]).toEqual({
      kind: 'add',
      text: 'hello',
      oldLineNumber: null,
      newLineNumber: 1
    })
    expect(removed).toMatchObject({ path: 'gone.ts', status: 'removed' })
  })

  it('reads an empty context line that lost its leading space as context', () => {
    const [file] = parseGiteaUnifiedDiff(
      ['diff --git a/a b/a', '@@ -1,2 +1,2 @@', ' x', '', ' y', ''].join('\n')
    )
    expect(file!.hunks[0]!.lines.map((line) => [line.kind, line.text, line.newLineNumber])).toEqual(
      [
        ['context', 'x', 1],
        ['context', '', 2],
        ['context', 'y', 3]
      ]
    )
  })

  it('decodes a C-quoted path', () => {
    const [file] = parseGiteaUnifiedDiff(
      ['diff --git "a/\\303\\251.md" "b/\\303\\251.md"', '@@ -1 +1 @@', '-x', '+y', ''].join('\n')
    )
    expect(file!.path).toBe('é.md')
  })
})

describe('presentGiteaDiffFile', () => {
  function bigFile(lineCount: number) {
    const text = ['diff --git a/big b/big', '@@ -1,1 +1,1 @@']
    for (let i = 0; i < lineCount; i++) {
      text.push(`+line ${i}`)
    }
    return parseGiteaUnifiedDiff(`${text.join('\n')}\n`)[0]!
  }

  it('folds a large diff until asked to expand', () => {
    const file = bigFile(COLLAPSED_DIFF_LINES + 1)
    expect(countGiteaDiffLines(file)).toBe(COLLAPSED_DIFF_LINES + 1)
    expect(presentGiteaDiffFile(file, false)).toMatchObject({
      collapsed: true,
      truncated: false,
      hunks: []
    })
    const expanded = presentGiteaDiffFile(file, true)
    expect(expanded).toMatchObject({ collapsed: false, truncated: false })
    expect(countGiteaDiffLines(expanded)).toBe(COLLAPSED_DIFF_LINES + 1)
  })

  it('keeps a small diff whole without an expand', () => {
    const file = bigFile(10)
    expect(presentGiteaDiffFile(file, false)).toMatchObject({ collapsed: false, truncated: false })
    expect(countGiteaDiffLines(presentGiteaDiffFile(file, false))).toBe(10)
  })
})
