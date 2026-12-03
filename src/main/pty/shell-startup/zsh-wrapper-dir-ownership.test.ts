import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ZSH_WRAPPER_DIR_MARKER_FILE } from './shell-templates'
import { resolveInheritedZdotdir, resolveInheritedZdotdirAsync } from './zsh-wrapper-dir-ownership'

let root: string

function makeDir(name: string, files: readonly string[]): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  for (const file of files) {
    writeFileSync(join(dir, file), '')
  }
  return dir
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'zdotdir-ownership-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('resolveInheritedZdotdirAsync', () => {
  it('matches the sync lookup for user, wrapper, empty and absent directories', async () => {
    const user = makeDir('user', ['.zshrc'])
    const marked = makeDir('marked', ['.zshrc', ZSH_WRAPPER_DIR_MARKER_FILE])
    const legacy = makeDir('shell-ready/zsh', ['.zshenv'])
    const empty = makeDir('empty', [])
    const envs = [
      {},
      { ZDOTDIR: `${user}/` },
      { ZDOTDIR: marked, ORCA_ORIG_ZDOTDIR: user },
      { ZDOTDIR: legacy },
      { ZDOTDIR: empty, ORCA_ORIG_ZDOTDIR: join(root, 'missing') }
    ]

    const results = await Promise.all(envs.map((env) => resolveInheritedZdotdirAsync(env)))

    expect(results).toEqual(envs.map((env) => resolveInheritedZdotdir(env)))
    expect(results).toEqual([null, `${user}/`, user, null, null])
  })
})
