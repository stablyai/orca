import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { mergeUpstreamFiles } from '../scripts/merge-upstream-files.mjs'

const LINES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', '']

function edit(line: number, text: string): string {
  return LINES.with(line, text).join('\n')
}

describe('mergeUpstreamFiles', () => {
  let root: string

  function write(tree: string, files: Record<string, string>): void {
    for (const [file, text] of Object.entries(files)) {
      const path = join(root, tree, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    }
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-xterm-merge-test-'))
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('keeps Orca edits, takes upstream edits, and reports what needs a person', async () => {
    const base = LINES.join('\n')
    write('base', {
      'src/both.ts': base,
      'src/upstream.ts': base,
      'src/orca.ts': base,
      'src/clash.ts': base,
      'src/gone.ts': base,
      'src/gone-but-edited.ts': base,
      'src/pruned.ts': base
    })
    write('theirs', {
      'src/both.ts': edit(6, 'SEVEN'),
      'src/upstream.ts': edit(0, 'ONE'),
      'src/orca.ts': base,
      'src/clash.ts': edit(3, 'upstream'),
      'src/pruned.ts': edit(0, 'ONE'),
      'src/new.ts': 'new\n',
      'outside.ts': 'ignored\n'
    })
    write('ours', {
      'src/both.ts': edit(0, 'ONE'),
      'src/upstream.ts': base,
      'src/orca.ts': edit(2, 'THREE'),
      'src/clash.ts': edit(3, 'orca'),
      'src/gone.ts': base,
      'src/gone-but-edited.ts': edit(1, 'TWO')
    })

    const report = await mergeUpstreamFiles({
      ours: join(root, 'ours'),
      base: join(root, 'base'),
      theirs: join(root, 'theirs'),
      paths: ['src']
    })

    const read = (file: string) => readFileSync(join(root, 'ours', file), 'utf8')
    expect(read('src/both.ts')).toBe('ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n')
    expect(read('src/upstream.ts')).toBe(edit(0, 'ONE'))
    expect(read('src/orca.ts')).toBe(edit(2, 'THREE'))
    expect(read('src/clash.ts')).toContain('<<<<<<< orca\norca\n')
    expect(read('src/gone-but-edited.ts')).toBe(edit(1, 'TWO'))
    expect(existsSync(join(root, 'ours/src/gone.ts'))).toBe(false)
    expect(existsSync(join(root, 'ours/src/pruned.ts'))).toBe(false)
    expect(existsSync(join(root, 'ours/outside.ts'))).toBe(false)
    expect(report).toEqual({
      added: ['src/new.ts'],
      updated: ['src/upstream.ts'],
      merged: ['src/both.ts', 'src/clash.ts'],
      removed: ['src/gone.ts'],
      conflicts: [
        'src/clash.ts: 1 overlapping edits',
        'src/gone-but-edited.ts: upstream deleted it, Orca changed it',
        'src/pruned.ts: Orca deleted it, upstream changed it'
      ]
    })
  })
})
