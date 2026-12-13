import { randomUUID } from 'node:crypto'
import { readFile, readdir, realpath, lstat, unlink, symlink, rename } from 'node:fs/promises'
import { basename, dirname, join, posix, win32 } from 'node:path'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { botToolsPath } from './bot-tools-path'
import { stageCredentialFile } from '../credentials/credential-file-io'
import { BOT_AGENT_SKILLS_FOLDERS, BOT_OWN_SKILLS_FOLDER } from '../../shared/bots/bot-package'
import { linkBotOwnSkills } from './bot-own-skills'
import { linksTo } from './bot-own-skills-dir-link'
import { sameSkillPath } from './bot-skill-copy-tree'

function movedPath(value: string, from: string, to: string, platform: NodeJS.Platform): string {
  const paths = platform === 'win32' ? win32 : posix
  const normalized = platform === 'win32' ? paths.normalize(value) : value
  const source = platform === 'win32' ? paths.normalize(from) : from
  const key = (path: string) => (platform === 'win32' ? path.toLowerCase() : path)
  if (
    paths.isAbsolute(value) &&
    (key(normalized) === key(source) || key(normalized).startsWith(`${key(source)}${paths.sep}`))
  ) {
    return paths.join(to, paths.relative(source, normalized))
  }
  const equal = value.indexOf('=')
  if (value.startsWith('--') && equal > 0) {
    return `${value.slice(0, equal + 1)}${movedPath(value.slice(equal + 1), from, to, platform)}`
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
export async function rebaseMovedBotTools(
  home: string,
  from: string,
  to: string,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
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
      server.command = movedPath(server.command, from, to, platform)
    }
    if (Array.isArray(server.args)) {
      server.args = server.args.map((arg: unknown) =>
        typeof arg === 'string' ? movedPath(arg, from, to, platform) : arg
      )
    }
    if (server.env && typeof server.env === 'object') {
      for (const [key, value] of Object.entries(server.env)) {
        if (typeof value === 'string') {
          server.env[key] = movedPath(value, from, to, platform)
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

async function replaceSkillLink(link: string, target: string): Promise<void> {
  const staged = `${link}.orca-home-move-${randomUUID()}`
  try {
    await symlink(target, staged, process.platform === 'win32' ? 'junction' : 'dir')
    await rename(staged, link).catch(async (error: NodeJS.ErrnoException) => {
      if (
        process.platform !== 'win32' ||
        !['EEXIST', 'EPERM', 'EACCES'].includes(error.code ?? '')
      ) {
        throw error
      }
      const backup = `${link}.orca-home-move-${randomUUID()}`
      // Windows cannot always replace an existing directory junction with rename.
      // Retain that junction until its staged replacement is installed.
      await rename(link, backup)
      try {
        await rename(staged, link)
      } catch (installError) {
        await rename(backup, link)
        throw installError
      }
      await unlink(backup)
    })
  } finally {
    await unlink(staged).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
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

  const repaired: { link: string; target: string }[] = []
  for (const folder of Object.values(BOT_AGENT_SKILLS_FOLDERS)) {
    const segments = folder.split('/')
    if ((await realFolderUnderRoot(home, realHome, segments.slice(0, -1))) !== 'real') {
      continue
    }
    const dir = join(realHome, folder)
    if (await wasOwnedLink(dir)) {
      const target = join(realHome, BOT_OWN_SKILLS_FOLDER)
      await replaceSkillLink(dir, target)
      repaired.push({ link: dir, target })
      continue
    }
    if ((await realFolderUnderRoot(home, realHome, segments)) !== 'real') {
      continue
    }
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const link = join(dir, entry.name)
      if (entry.isSymbolicLink() && (await wasOwnedLink(link, entry.name))) {
        const target = join(realHome, BOT_OWN_SKILLS_FOLDER, entry.name)
        repaired.push({ link, target })
        await replaceSkillLink(link, target)
      }
    }
  }
  await linkBotOwnSkills(home)
  for (const { link, target } of repaired) {
    if (
      !(await linksTo(link, target, process.platform)) &&
      !sameSkillPath(await realpath(link).catch(() => null), target, process.platform)
    ) {
      throw new Error(
        'The moved bot’s skill link could not be restored. Retry or roll back the move.'
      )
    }
  }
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
