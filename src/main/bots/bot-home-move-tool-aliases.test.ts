import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  assertMovableToolsPath,
  prepareMovedBotToolCommands,
  rebaseMovedBotTools
} from './bot-home-move-tools'
import { botToolsPath } from './bot-tools-path'

it.skipIf(process.platform === 'win32').each(['directory', 'external command'])(
  'keeps %s paths usable after a home alias breaks',
  async (kind) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-home-alias-')))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const home = join(root, 'a')
    const alias = join(root, 'alias')
    const moved = join(root, 'after')
    const external = join(root, 'external')
    const unrelated = join(root, 'unrelated')
    await mkdir(join(home, '.orca'), { recursive: true })
    await mkdir(external)
    await symlink(home, alias)
    await symlink(external, unrelated)
    await writeFile(join(external, 'bash'), 'fixture')
    await symlink('bash', join(external, 'sh'))
    const command = `${alias}/../external/sh`
    const args = [`--directory=${alias}`, `${alias}/`, unrelated, `${unrelated}/../external/sh`]
    await writeFile(
      botToolsPath(home),
      JSON.stringify({
        servers: [{ name: 'local', command, args, env: { HOME_DIR: alias, OTHER: unrelated } }]
      })
    )
    for (const [from, to] of [
      [home, moved],
      [moved, home]
    ]) {
      await assertMovableToolsPath(from, to)
      await prepareMovedBotToolCommands(from)
      await rename(from, to)
      await rebaseMovedBotTools(to, from, to)
      const server = JSON.parse(await readFile(botToolsPath(to), 'utf8')).servers[0]
      if (kind === 'directory') {
        expect(server.args[0]).toBe(`--directory=${to}`)
        expect(await realpath(server.args[1])).toBe(to)
        expect(server.args.slice(2)).toEqual(args.slice(2))
        expect(server.env).toEqual({ HOME_DIR: to, OTHER: unrelated })
      } else {
        expect(server.command).toBe(join(external, 'sh'))
        expect(await readFile(server.command, 'utf8')).toBe('fixture')
      }
    }
  }
)
