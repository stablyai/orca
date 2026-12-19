import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { discover } from './discovery'
import type { Launch, Source } from './protocol'

test('the selected workspace and home determine which project fallback a user sees', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-context-')))
  try {
    const home = join(root, 'new user')
    const workspace = join(root, 'sample project')
    await mkdir(home)
    await mkdir(workspace)
    assert.deepEqual((await discover(workspace, home)).sources, [])

    await writeFile(join(workspace, 'CLAUDE.md'), '# Project')
    const names = (sources: Source[], agent: Launch) =>
      sources.filter((file) => file.launches.includes(agent)).map((file) => file.name)
    assert.deepEqual(names((await discover(workspace, home)).sources, 'Hermes'), ['CLAUDE.md'])

    await writeFile(join(workspace, 'AGENTS.md'), '# Shared project instructions')
    const mixed = (await discover(workspace, home)).sources
    assert.deepEqual(names(mixed, 'Claude Code'), ['CLAUDE.md'])
    assert.deepEqual(names(mixed, 'Codex CLI'), ['AGENTS.md'])
    assert.deepEqual(names(mixed, 'Hermes'), ['AGENTS.md'])

    await rm(join(workspace, 'CLAUDE.md'))
    assert.deepEqual(names((await discover(workspace, home)).sources, 'Claude Code'), ['AGENTS.md'])

    await mkdir(join(home, '.codex'))
    await writeFile(join(home, '.codex', 'AGENTS.md'), '# My instructions')
    assert.deepEqual(
      (await discover(workspace, home)).sources
        .filter((file) => file.scope === 'User')
        .map((file) => file.entry),
      [join(home, '.codex', 'AGENTS.md')]
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
