import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { indexLibrary, createMemoryLibraryStore } from '.'

const dirs: string[] = []

async function checkout(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'library-'))
  dirs.push(root)
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return root
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('library index', () => {
  it('rebuilds from git: removed files drop out and edits change the version', async () => {
    const store = createMemoryLibraryStore()
    const root = await checkout({
      'skills/deploy/SKILL.md':
        '---\nname: Deploy\ndescription: Ship safely\n---\nRun the checks.\n',
      'rules/no-force-push.md': '# No force push\n\nNever force push to main.\n',
      'notes/ignored.md': 'not a library folder'
    })
    await indexLibrary(store, [{ source: 'org', root }])
    const first = await store.search({})
    expect(first.map((entry) => [entry.kind, entry.title, entry.path])).toEqual([
      ['rule', 'No force push', 'rules/no-force-push.md'],
      ['skill', 'Deploy', 'skills/deploy/SKILL.md']
    ])
    expect(first[1].summary).toBe('Ship safely')
    expect((await store.search({ text: 'force main' })).map((entry) => entry.title)).toEqual([
      'No force push'
    ])

    await writeFile(join(root, 'skills/deploy/SKILL.md'), 'Run the checks twice.\n')
    await rm(join(root, 'rules'), { recursive: true })
    await indexLibrary(store, [{ source: 'org', root }])
    const second = await store.search({})
    expect(second).toHaveLength(1)
    expect(second[0].title).toBe('deploy')
    expect(second[0].version).not.toBe(first[1].version)
  })
})
