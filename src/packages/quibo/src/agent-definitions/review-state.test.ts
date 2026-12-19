import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { readReviewState } from './review-state'

const root = mkdtempSync(join(tmpdir(), 'quibo-review-'))
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd: root
  })

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('readReviewState', () => {
  it('reports every file that differs from the default branch as unreviewed', async () => {
    git('init', '--quiet')
    writeFileSync(join(root, 'same.md'), 'a\n')
    writeFileSync(join(root, 'edited.md'), 'a\n')
    git('add', '.')
    git('-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'base')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('remote', 'add', 'origin', 'https://user:token@github.com/acme/shop.git')
    writeFileSync(join(root, 'edited.md'), 'b\n')
    writeFileSync(join(root, 'new.md'), 'a\n')

    expect(await readReviewState(root, ['same.md', 'edited.md', 'new.md'])).toEqual({
      base: 'origin/main',
      unreviewed: ['edited.md', 'new.md'],
      links: {
        'same.md': 'https://github.com/acme/shop/blob/main/same.md',
        'edited.md': 'https://github.com/acme/shop/blob/main/edited.md'
      }
    })
  })
})
