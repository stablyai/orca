import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as fsPromises from 'node:fs/promises'
import { botToolsPath } from './bot-tools-path'
import { rebaseMovedBotOwnSkills, rebaseMovedBotTools } from './bot-home-move-paths'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  return { ...actual, symlink: vi.fn(actual.symlink) }
})

const linkType = process.platform === 'win32' ? 'junction' : 'dir'
const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-move-paths-')))
  roots.push(root)
  const home = join(root, 'before')
  await mkdir(join(home, '.orca'), { recursive: true })
  return { root, home }
}

it('rebases Windows stdio paths across separator and case variants without touching sibling homes', async () => {
  const { home } = await fixture()
  await writeFile(
    botToolsPath(home),
    JSON.stringify({
      servers: [
        {
          name: 'local',
          command: 'C:/Users/owner/bots/before/tool.exe',
          args: [
            '--config=c:/users/OWNER/bots/before/config.json',
            'C:/Users/owner/bots/before-other/keep'
          ],
          env: { HOME: 'c:\\Users\\owner\\bots\\before', KEEP: 'relative/path' }
        }
      ]
    })
  )
  await rebaseMovedBotTools(
    home,
    'C:\\Users\\owner\\bots\\before',
    'C:\\Users\\owner\\bots\\after',
    'win32'
  )
  expect(JSON.parse(await readFile(botToolsPath(home), 'utf8')).servers[0]).toEqual({
    name: 'local',
    command: 'C:\\Users\\owner\\bots\\after\\tool.exe',
    args: [
      '--config=C:\\Users\\owner\\bots\\after\\config.json',
      'C:/Users/owner/bots/before-other/keep'
    ],
    env: { HOME: 'C:\\Users\\owner\\bots\\after', KEEP: 'relative/path' }
  })
})

it('preserves the old whole-directory skill link when its replacement fails so the move can retry', async () => {
  const { home, root } = await fixture()
  await mkdir(join(home, 'skills'))
  await mkdir(join(home, '.claude'))
  await symlink(join(home, 'skills'), join(home, '.claude', 'skills'), linkType)
  const moved = join(root, 'after')
  await rename(home, moved)
  vi.mocked(fsPromises.symlink).mockRejectedValueOnce(new Error('skill link denied'))
  await expect(rebaseMovedBotOwnSkills(moved, home)).rejects.toThrow('skill link denied')
  expect(await readlink(join(moved, '.claude', 'skills'))).toBe(join(home, 'skills'))
  await rebaseMovedBotOwnSkills(moved, home)
  expect(await readlink(join(moved, '.claude', 'skills'))).toBe(join(moved, 'skills'))
})

it('repairs whole-directory and per-skill owned links and preserves external links', async () => {
  const { home, root } = await fixture()
  await mkdir(join(home, 'skills', 'keeper'), { recursive: true })
  await mkdir(join(home, '.claude'))
  await mkdir(join(home, '.agents', 'skills'), { recursive: true })
  await symlink(join(home, 'skills'), join(home, '.claude', 'skills'), linkType)
  await symlink(join(home, 'skills', 'keeper'), join(home, '.agents', 'skills', 'keeper'), linkType)
  await symlink(root, join(home, '.agents', 'skills', 'external'), linkType)
  const moved = join(root, 'after')
  await rename(home, moved)
  await rebaseMovedBotOwnSkills(moved, home)
  expect(await readlink(join(moved, '.claude', 'skills'))).toBe(join(moved, 'skills'))
  expect(await readlink(join(moved, '.agents', 'skills', 'keeper'))).toBe(
    join(moved, 'skills', 'keeper')
  )
  expect(await readlink(join(moved, '.agents', 'skills', 'external'))).toBe(root)
})

it('accepts a repaired per-skill link when the normal sync replaces its parent with a whole-directory link', async () => {
  const { home, root } = await fixture()
  await mkdir(join(home, 'skills', 'keeper'), { recursive: true })
  await mkdir(join(home, '.claude', 'skills'), { recursive: true })
  await symlink(join(home, 'skills', 'keeper'), join(home, '.claude', 'skills', 'keeper'), linkType)
  const moved = join(root, 'after')
  await rename(home, moved)
  await rebaseMovedBotOwnSkills(moved, home)
  expect(await realpath(join(moved, '.claude', 'skills', 'keeper'))).toBe(
    join(moved, 'skills', 'keeper')
  )
})

it.each(['retry', 'rollback'])(
  'recovers interrupted junction artifacts on %s and retains them when linking is refused',
  async (mode) => {
    const { home, root } = await fixture()
    await mkdir(join(home, 'skills'))
    await mkdir(join(home, '.claude'))
    const moved = join(root, 'after')
    await rename(home, moved)
    const parent = join(moved, '.claude')
    const backup = join(parent, 'skills.orca-home-move-11111111-1111-4111-8111-111111111111')
    const staged = join(parent, 'skills.orca-home-move-22222222-2222-4222-8222-222222222222')
    await symlink(join(home, 'skills'), backup, linkType)
    await symlink(join(moved, 'skills'), staged, linkType)
    const goal = mode === 'retry' ? moved : home
    const previous = mode === 'retry' ? home : moved
    if (mode === 'rollback') {
      await rename(moved, home)
    }
    const goalParent = join(goal, '.claude')
    vi.mocked(fsPromises.symlink).mockRejectedValueOnce(new Error('skill link denied'))
    await expect(rebaseMovedBotOwnSkills(goal, previous)).rejects.toThrow('skill link denied')
    expect(
      (await readdir(goalParent)).filter((name) => name.includes('.orca-home-move-'))
    ).toHaveLength(2)
    await rebaseMovedBotOwnSkills(goal, previous)
    expect(await realpath(join(goalParent, 'skills'))).toBe(join(goal, 'skills'))
    expect((await readdir(goalParent)).filter((name) => name.includes('.orca-home-move-'))).toEqual(
      []
    )
  }
)

it('recovers per-skill artifacts without removing unrelated files or external links', async () => {
  const { home, root } = await fixture()
  await mkdir(join(home, 'skills', 'keeper'), { recursive: true })
  await mkdir(join(home, '.agents', 'skills'), { recursive: true })
  const moved = join(root, 'after')
  await rename(home, moved)
  const parent = join(moved, '.agents', 'skills')
  const backup = join(parent, 'keeper.orca-home-move-11111111-1111-4111-8111-111111111111')
  const unrelated = join(parent, 'external.orca-home-move-22222222-2222-4222-8222-222222222222')
  await symlink(join(home, 'skills', 'keeper'), backup, linkType)
  await symlink(root, unrelated, linkType)
  await writeFile(join(parent, 'owner.txt'), 'preserve')
  await rebaseMovedBotOwnSkills(moved, home)
  expect(await realpath(join(parent, 'keeper'))).toBe(join(moved, 'skills', 'keeper'))
  expect(await readlink(unrelated)).toBe(root)
  expect(await readFile(join(parent, 'owner.txt'), 'utf8')).toBe('preserve')
  expect(await readdir(parent)).not.toContain(
    'keeper.orca-home-move-11111111-1111-4111-8111-111111111111'
  )
})

it('allows normal skill sync to prune a legacy link whose skill was already deleted', async () => {
  const { home, root } = await fixture()
  await mkdir(join(home, 'skills'))
  await mkdir(join(home, '.agents', 'skills'), { recursive: true })
  await writeFile(join(home, '.agents', 'skills', 'owner.txt'), 'preserve')
  await symlink(
    join(home, 'skills', 'deleted'),
    join(home, '.agents', 'skills', 'deleted'),
    linkType
  )
  const moved = join(root, 'after')
  await rename(home, moved)
  await expect(rebaseMovedBotOwnSkills(moved, home)).resolves.toBeUndefined()
  expect(await readdir(join(moved, '.agents', 'skills'))).toEqual(['owner.txt'])
})

it.skipIf(process.platform === 'win32')(
  'preserves external skills reached through symlink parent traversal',
  async () => {
    const { home, root } = await fixture()
    const external = join(root, 'external')
    await mkdir(join(external, 'child'), { recursive: true })
    await mkdir(join(external, 'before', 'skills'), { recursive: true })
    await mkdir(join(home, '.claude'))
    await symlink(join(external, 'child'), join(root, 'jump'), 'dir')
    const target = `${root}/jump/../before/skills`
    await symlink(target, join(home, '.claude', 'skills'), 'dir')
    const moved = join(root, 'after')
    await rename(home, moved)
    await rebaseMovedBotOwnSkills(moved, home)
    expect(await readlink(join(moved, '.claude', 'skills'))).toBe(target)
    expect(await realpath(join(moved, '.claude', 'skills'))).toBe(
      join(external, 'before', 'skills')
    )
  }
)
