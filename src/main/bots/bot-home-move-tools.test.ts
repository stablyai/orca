import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  assertMovableToolsPath,
  prepareMovedBotToolCommands,
  rebaseMovedBotTools
} from './bot-home-move-paths'
import { botToolsPath } from './bot-tools-path'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-move-tools-')))
  roots.push(root)
  const home = join(root, 'a')
  await mkdir(join(home, '.orca'), { recursive: true })
  return { root, home }
}

it.skipIf(process.platform === 'win32')(
  'rebases equivalent dot path spellings while preserving symlink parent traversal',
  async () => {
    const { root, home } = await fixture()
    await mkdir(join(root, 'external', 'child'), { recursive: true })
    await symlink(join(root, 'external', 'child'), join(home, 'alias'), 'dir')
    const command = `${root}//./a/tool`
    await writeFile(join(home, 'tool'), 'fixture')
    await writeFile(
      botToolsPath(home),
      JSON.stringify({
        servers: [{ name: 'local', command, args: [`${home}/alias/../external-tool`] }]
      })
    )
    const moved = join(root, 'after')
    await rename(home, moved)
    await rebaseMovedBotTools(moved, home, moved)
    const server = JSON.parse(await readFile(botToolsPath(moved), 'utf8')).servers[0]
    expect(await readFile(server.command, 'utf8')).toBe('fixture')
    expect(server.args).toEqual([`${moved}/alias/../external-tool`])
  }
)

it('refuses prospective tools that exceed saved schema limits before changing the file or folder', async () => {
  const { root, home } = await fixture()
  const command = `${home}/${'x'.repeat(1024 - home.length - 1)}`
  const text = JSON.stringify({ servers: [{ name: 'local', command, args: [] }] })
  await writeFile(botToolsPath(home), text)
  await expect(assertMovableToolsPath(home, join(root, 'longer'))).rejects.toThrow('tools')
  expect(await readFile(botToolsPath(home), 'utf8')).toBe(text)
})

it('refuses an invalid rebased file before publishing it during recovery', async () => {
  const { root, home } = await fixture()
  const text = JSON.stringify({
    servers: [{ name: 'local', command: `${home}/${'x'.repeat(1024 - home.length - 1)}`, args: [] }]
  })
  await writeFile(botToolsPath(home), text)
  const moved = join(root, 'longer')
  await rename(home, moved)
  await expect(rebaseMovedBotTools(moved, home, moved)).rejects.toThrow('tools')
  expect(await readFile(botToolsPath(moved), 'utf8')).toBe(text)
})

it('preserves extra command fields on HTTP tools', async () => {
  const { root, home } = await fixture()
  const server = {
    name: 'http',
    url: 'https://synthetic.invalid/mcp',
    command: `${home}/extra`,
    args: [null]
  }
  const text = JSON.stringify({ servers: [server], extra: 'keep' })
  await writeFile(botToolsPath(home), text)
  await assertMovableToolsPath(home, join(root, 'after'))
  await rebaseMovedBotTools(home, home, join(root, 'after'))
  expect(await readFile(botToolsPath(home), 'utf8')).toBe(text)
})

it('rebases physical and registered tool paths through a linked root and rollback', async () => {
  const { root, home } = await fixture()
  const linked = join(root, 'linked')
  await symlink(root, linked, process.platform === 'win32' ? 'junction' : 'dir')
  const registered = join(linked, 'a')
  const destination = join(linked, 'after')
  const physicalDestination = join(root, 'after')
  const text = JSON.stringify({
    servers: [
      {
        name: 'local',
        command: join(home, 'tool'),
        args: [join(registered, 'data'), join(root, 'a-other', 'keep')]
      }
    ]
  })
  await writeFile(join(home, 'tool'), 'fixture')
  await writeFile(botToolsPath(home), text)
  await assertMovableToolsPath(registered, destination)
  await rename(registered, destination)
  await rebaseMovedBotTools(destination, registered, destination)
  const moved = JSON.parse(await readFile(botToolsPath(destination), 'utf8')).servers[0]
  expect(moved.command).toBe(join(physicalDestination, 'tool'))
  expect(moved.args).toEqual([join(destination, 'data'), join(root, 'a-other', 'keep')])
  expect(await readFile(moved.command, 'utf8')).toBe('fixture')
  await rebaseMovedBotTools(destination, registered, destination)
  await rename(destination, registered)
  await rebaseMovedBotTools(registered, destination, registered)
  expect(JSON.parse(await readFile(botToolsPath(registered), 'utf8'))).toEqual(JSON.parse(text))
})

it('preflights the physical source spelling before the linked home moves', async () => {
  const { root, home } = await fixture()
  const linked = join(root, 'linked')
  await symlink(root, linked, process.platform === 'win32' ? 'junction' : 'dir')
  const command = join(home, 'x'.repeat(1024 - home.length - 1))
  const text = JSON.stringify({ servers: [{ name: 'local', command, args: [] }] })
  await writeFile(botToolsPath(home), text)
  await expect(assertMovableToolsPath(join(linked, 'a'), join(linked, 'longer'))).rejects.toThrow(
    'tools'
  )
  expect(await readFile(botToolsPath(home), 'utf8')).toBe(text)
})

it.skipIf(process.platform === 'win32')(
  'prepares parent traversal before rename and keeps recovery and rollback executable',
  async () => {
    const { root, home } = await fixture()
    const command = `${home}/../a/tool`
    await writeFile(join(home, 'tool'), 'fixture')
    await writeFile(
      botToolsPath(home),
      JSON.stringify({ servers: [{ name: 'local', command, args: [] }] })
    )
    const moved = join(root, 'after')
    await assertMovableToolsPath(home, moved)
    await prepareMovedBotToolCommands(home)
    await rename(home, moved)
    await rebaseMovedBotTools(moved, home, moved)
    const server = JSON.parse(await readFile(botToolsPath(moved), 'utf8')).servers[0]
    expect(await readFile(server.command, 'utf8')).toBe('fixture')
    await rebaseMovedBotTools(moved, home, moved)
    await rename(moved, home)
    await rebaseMovedBotTools(home, moved, home)
    expect(
      await readFile(
        JSON.parse(await readFile(botToolsPath(home), 'utf8')).servers[0].command,
        'utf8'
      )
    ).toBe('fixture')
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps executable symlink parent traversal directed to the same external file',
  async () => {
    const { root, home } = await fixture()
    const external = join(root, 'external')
    await mkdir(join(external, 'child'), { recursive: true })
    await writeFile(join(external, 'tool'), 'external executable')
    await symlink(join(external, 'child'), join(home, 'alias'), 'dir')
    const command = `${home}/alias/../tool`
    await writeFile(
      botToolsPath(home),
      JSON.stringify({ servers: [{ name: 'local', command, args: [] }] })
    )
    const moved = join(root, 'after')
    await assertMovableToolsPath(home, moved)
    await prepareMovedBotToolCommands(home)
    expect(JSON.parse(await readFile(botToolsPath(home), 'utf8')).servers[0].command).toBe(command)
    await rename(home, moved)
    await rebaseMovedBotTools(moved, home, moved)
    const next = JSON.parse(await readFile(botToolsPath(moved), 'utf8')).servers[0].command
    expect(await realpath(next)).toBe(join(external, 'tool'))
    expect(await readFile(next, 'utf8')).toBe('external executable')
  }
)
