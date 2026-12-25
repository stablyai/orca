import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hashPluginTree } from '../artifacts/plugin-content-hash'
import { PluginDevNestedWorktrees } from './plugin-dev-nested-worktrees'

let root: string

async function write(path: string, text = ''): Promise<string> {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, text)
  return file
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-nested-worktree-'))
  await write('.git/HEAD', 'ref: refs/heads/main\n')
  await write('worker.js', 'export default function activate() {}\n')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('worktrees nested in a dev plugin folder', () => {
  it('stay out of the dev hash and its file limit but not out of an installed hash', async () => {
    const own = await hashPluginTree(root, { devFolder: true })
    expect(own).toMatchObject({ ok: true, fileCount: 1 })

    const marker = await write('.claude/worktrees/one/.git', 'gitdir: /repo/.git/worktrees/one\n')
    for (let index = 0; index < 2_000; index += 1) {
      await writeFile(join(dirname(marker), `${index}.js`), '')
    }

    expect(await hashPluginTree(root, { devFolder: true })).toEqual(own)
    expect(await hashPluginTree(root)).toEqual({
      ok: false,
      error: 'plugin exceeds the 2000-entry limit'
    })
  })

  it('stay quiet while in use or removed, and count once their files belong to the plugin', async () => {
    const worktrees = new PluginDevNestedWorktrees(root)
    const file = async (name: string) => {
      await write(`.claude/worktrees/${name}/.git`, `gitdir: /repo/.git/worktrees/${name}\n`)
      return write(`.claude/worktrees/${name}/index.js`)
    }
    const [used, removed, edited] = await Promise.all(['used', 'removed', 'edited'].map(file))
    await worktrees.scan()

    await rm(dirname(removed), { recursive: true })
    await rm(join(dirname(edited), '.git'))
    const edits = await worktrees.pluginEdits([
      { type: 'update', path: used },
      { type: 'delete', path: removed },
      { type: 'delete', path: dirname(removed) },
      { type: 'update', path: edited }
    ])

    expect([...edits]).toEqual([edited])
  })

  it('leave submodules and clones as plugin content', async () => {
    await write('vendor/lib/.git', 'gitdir: ../../.git/modules/vendor/lib\n')
    await write('worktrees/lib/.git', 'gitdir: ../../.git/modules/worktrees/lib\n')
    await write('.git/modules/worktrees/lib/config', '[core]\n')
    await write('vendor/clone/.git/HEAD', 'ref: refs/heads/main\n')
    const files = ['vendor/lib/index.js', 'worktrees/lib/index.js', 'vendor/clone/index.js']
    for (const path of files) {
      const before = await hashPluginTree(root, { devFolder: true })
      await write(path, 'edited')
      expect(await hashPluginTree(root, { devFolder: true })).not.toEqual(before)
    }

    const paths = files.map((path) => join(root, path))
    const worktrees = new PluginDevNestedWorktrees(root)
    await worktrees.scan()
    const edits = await worktrees.pluginEdits(paths.map((path) => ({ type: 'update', path })))
    expect([...edits]).toEqual(paths)
  })
})
