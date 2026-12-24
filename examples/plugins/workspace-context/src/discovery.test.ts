import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { discover, inside } from './discovery'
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

test('linked instructions stay inside local workspaces and recursive rules stop at cycles', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'context-roots-')))
  try {
    const home = join(root, 'home')
    const workspace = join(root, 'app')
    const shared = join(root, 'shared')
    const rules = join(workspace, '.claude', 'rules')
    await mkdir(join(rules, 'nested'), { recursive: true })
    await mkdir(shared)
    const approved = join(shared, 'instructions.md')
    const outside = join(root, 'outside.md')
    const nested = join(rules, 'nested', 'policy.md')
    const team = join(workspace, 'team-rules')
    const linked = join(team, 'linked.md')
    await mkdir(team)
    await writeFile(linked, '# Team rules')
    await symlink(team, join(rules, 'team'), 'dir')
    const policies = join(shared, 'policies')
    const policy = join(policies, 'shared.md')
    await mkdir(policies)
    await writeFile(policy, '# Shared policy')
    await symlink(policies, join(rules, 'approved'), 'dir')
    await writeFile(approved, '# Team')
    await writeFile(outside, '# Outside')
    await writeFile(nested, '# Policy')
    await symlink(approved, join(workspace, 'AGENTS.md'), 'file')
    await symlink(outside, join(rules, 'external.md'), 'file')
    await symlink(rules, join(rules, 'nested', 'again'), 'dir')
    const catalog = await discover(workspace, home, async (path) => inside(shared, path))
    assert.deepEqual(
      catalog.sources.map((source) => source.target).sort(),
      [approved, policy, linked, nested].sort()
    )
    assert.deepEqual(
      (await discover(workspace, home)).sources.map((source) => source.target).sort(),
      [linked, nested].sort()
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('project Gemini settings cannot promote a private user file to a trusted link target', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gemini-scopes-')))
  try {
    const home = join(root, 'home')
    const workspace = join(root, 'app')
    const personal = join(home, '.gemini')
    const project = join(workspace, '.gemini')
    await mkdir(personal, { recursive: true })
    await mkdir(project, { recursive: true })
    await writeFile(join(personal, 'settings.json'), '{"context":{"fileName":"USER.md"}}')
    await writeFile(join(project, 'settings.json'), '{"context":{"fileName":"TEAM.md"}}')
    const user = join(personal, 'USER.md')
    const team = join(workspace, 'TEAM.md')
    const privateNote = join(personal, 'TEAM.md')
    await writeFile(user, 'Personal instructions')
    await writeFile(team, 'Project instructions')
    await writeFile(privateNote, 'Personal notes')
    await symlink(privateNote, join(workspace, 'AGENTS.md'), 'file')
    const catalog = await discover(workspace, home)
    assert.deepEqual(catalog.sources.map((source) => source.target).sort(), [team, user].sort())
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
