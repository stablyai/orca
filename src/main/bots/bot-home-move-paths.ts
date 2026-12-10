import { readFile, readdir, realpath, lstat, unlink, symlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { botToolsPath } from './bot-tools-path'
import { stageCredentialFile } from '../credentials/credential-file-io'
import { BOT_AGENT_SKILLS_FOLDERS, BOT_OWN_SKILLS_FOLDER } from '../../shared/bots/bot-package'
import { linkBotOwnSkills } from './bot-own-skills'
import { linksTo } from './bot-own-skills-dir-link'

function movedPath(value: string, from: string, to: string): string {
  const absolute = isAbsolute(value) && (value === from || value.startsWith(`${from}${sep}`))
  if (absolute) {
    return join(to, relative(from, value))
  }
  const equal = value.indexOf('=')
  if (value.startsWith('--') && equal > 0) {
    return `${value.slice(0, equal + 1)}${movedPath(value.slice(equal + 1), from, to)}`
  }
  return value
}

export async function assertMovableToolsPath(home: string): Promise<void> {
  const file = botToolsPath(home)
  const parent = await realFolderUnderRoot(home, await realpath(home), ['.orca'])
  if (
    parent === 'other' ||
    (parent === 'real' && (await botHomeMovePathExists(file)) && !(await lstat(file)).isFile())
  ) {
    throw new Error('Moving this bot requires a local tools file inside its home.')
  }
}

/** Only the executable, argv and environment path values in Orca's saved stdio tools. */
export async function rebaseMovedBotTools(home: string, from: string, to: string): Promise<void> {
  await assertMovableToolsPath(home)
  const file = botToolsPath(home)
  if (!(await botHomeMovePathExists(file))) {
    return
  }
  const text = await readFile(file, 'utf8')
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('Repair the saved tools file before moving this bot home.')
  }
  if (!json || typeof json !== 'object' || !('servers' in json) || !Array.isArray(json.servers)) {
    throw new Error('Repair the saved tools file before moving this bot home.')
  }
  for (const server of json.servers) {
    if (!server || typeof server !== 'object' || !('command' in server)) {
      continue
    }
    if (typeof server.command === 'string') {
      server.command = movedPath(server.command, from, to)
    }
    if (Array.isArray(server.args)) {
      server.args = server.args.map((arg: unknown) =>
        typeof arg === 'string' ? movedPath(arg, from, to) : arg
      )
    }
    if (server.env && typeof server.env === 'object') {
      for (const [key, value] of Object.entries(server.env)) {
        if (typeof value === 'string') {
          server.env[key] = movedPath(value, from, to)
        }
      }
    }
  }
  const updated = `${JSON.stringify(json, null, 2)}\n`
  if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(json)) {
    await stageCredentialFile(file, updated, {
      durable: true,
      createDirectory: true,
      requirePrivateWindowsFile: true
    })
  }
}

/** Repair only Orca's links into this home's own skills; external and user-owned links stay. */
export async function rebaseMovedBotOwnSkills(home: string, previous: string): Promise<void> {
  const realHome = await realpath(home)
  const previousRealHome = join(dirname(realHome), basename(previous))
  const oldSkills = join(previous, BOT_OWN_SKILLS_FOLDER)
  const oldRealSkills = join(previousRealHome, BOT_OWN_SKILLS_FOLDER)
  const wasOwnedLink = async (link: string, entry = '') =>
    (await linksTo(link, join(oldRealSkills, entry), process.platform)) ||
    (oldSkills !== oldRealSkills && (await linksTo(link, join(oldSkills, entry), process.platform)))

  for (const folder of Object.values(BOT_AGENT_SKILLS_FOLDERS)) {
    const segments = folder.split('/')
    if ((await realFolderUnderRoot(home, realHome, segments.slice(0, -1))) !== 'real') {
      continue
    }
    const dir = join(realHome, folder)
    if (await wasOwnedLink(dir)) {
      await unlink(dir)
      continue
    }
    if ((await realFolderUnderRoot(home, realHome, segments)) !== 'real') {
      continue
    }
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const link = join(dir, entry.name)
      if (entry.isSymbolicLink() && (await wasOwnedLink(link, entry.name))) {
        await unlink(link)
        await symlink(
          join(realHome, BOT_OWN_SKILLS_FOLDER, entry.name),
          link,
          process.platform === 'win32' ? 'junction' : 'dir'
        )
      }
    }
  }
  await linkBotOwnSkills(home)
}

export async function botHomeMovePathExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}
