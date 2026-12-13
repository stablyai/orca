import { readFile, realpath, lstat } from 'node:fs/promises'
import { basename, dirname, join, posix, win32, sep } from 'node:path'
import { BotToolServerSchema } from '../../shared/bot-tools'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { stageCredentialFile } from '../credentials/credential-file-io'
import { botToolsPath } from './bot-tools-path'

// Only remove dot segments. A parent segment can traverse a symlink.
function normalizePosixDots(path: string): string {
  return path
    .replace(/\/+/g, '/')
    .replace(/\/(?:\.\/)+/g, '/')
    .replace(/\/\.$/, '')
}

function within(path: string, home: string): boolean {
  return path === home || path.startsWith(`${home}${sep}`)
}

function movedPath(value: string, from: string, to: string, platform: NodeJS.Platform): string {
  const paths = platform === 'win32' ? win32 : posix
  const normalize = platform === 'win32' ? win32.normalize : normalizePosixDots
  const normalized = normalize(value)
  const source = normalize(from)
  const key = (path: string) => (platform === 'win32' ? path.toLowerCase() : path)
  if (
    paths.isAbsolute(value) &&
    (key(normalized) === key(source) || key(normalized).startsWith(`${key(source)}${paths.sep}`))
  ) {
    return `${to}${normalized.slice(source.length)}`
  }
  const equal = value.indexOf('=')
  if (value.startsWith('--') && equal > 0) {
    return `${value.slice(0, equal + 1)}${movedPath(value.slice(equal + 1), from, to, platform)}`
  }
  return value
}

async function localToolsFile(home: string): Promise<string | null> {
  const file = botToolsPath(home)
  const parent = await realFolderUnderRoot(home, await realpath(home), ['.orca'])
  if (parent === 'other') {
    throw new Error('Moving this bot requires a local tools file inside its home.')
  }
  try {
    if (!(await lstat(file)).isFile()) {
      throw new Error('Moving this bot requires a local tools file inside its home.')
    }
    return await readFile(file, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

type HomePaths = readonly { from: string; to: string }[]

async function homePaths(
  home: string,
  from: string,
  to: string,
  platform: NodeJS.Platform
): Promise<HomePaths> {
  const paths = [{ from, to }]
  if (platform === process.platform) {
    const parent = dirname(await realpath(home))
    paths.push({ from: join(parent, basename(from)), to: join(parent, basename(to)) })
  }
  return paths
}

function rebasedTools(text: string, homes: HomePaths, platform: NodeJS.Platform): string {
  const move = (value: string) => {
    for (const { from, to } of homes) {
      const moved = movedPath(value, from, to, platform)
      if (moved !== value) {
        return moved
      }
    }
    return value
  }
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
    const parsed = BotToolServerSchema.safeParse(server)
    if (!parsed.success) {
      throw new Error('Repair the saved tools file before moving this bot home.')
    }
    if ('command' in parsed.data) {
      server.command = move(server.command)
      server.args = server.args.map((arg: string) => move(arg))
      for (const [key, value] of Object.entries(server.env ?? {})) {
        if (typeof value === 'string') {
          server.env[key] = move(value)
        }
      }
    }
    if (!BotToolServerSchema.safeParse(server).success) {
      throw new Error(
        'The moved tools file would be invalid. Shorten the folder name or repair the tools before moving.'
      )
    }
  }
  if (new Set(json.servers.map((server) => server.name)).size !== json.servers.length) {
    throw new Error('Repair duplicate names in the saved tools file before moving this bot home.')
  }
  return `${JSON.stringify(json, null, 2)}\n`
}

async function resolveToolDirectory(
  path: string,
  parts: string[],
  lastParent: number
): Promise<string> {
  if (lastParent !== parts.length - 1) {
    try {
      return posix.join(await realpath(posix.dirname(path)), posix.basename(path))
    } catch (error) {
      // An output directory after the traversal might not exist yet.
      if (
        lastParent === -1 ||
        !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
      ) {
        throw error
      }
    }
  }
  const parent = await realpath(parts.slice(0, lastParent + 1).join('/'))
  return posix.join(parent, parts.slice(lastParent + 1).join('/'))
}

// A path can enter the home through an alias and leave again via '..'
// or another link. The final target alone cannot show that dependency.
async function traversesHome(path: string, realHome: string): Promise<boolean> {
  let parent = posix.dirname(path)
  while (parent !== '/') {
    const resolved = await realpath(parent).catch(() => null)
    if (resolved && within(resolved, realHome)) {
      return true
    }
    parent = posix.dirname(parent)
  }
  return false
}

async function canonicalToolPaths(home: string, text: string): Promise<string> {
  if (process.platform === 'win32') {
    return text
  }
  const json = JSON.parse(rebasedTools(text, [], process.platform))
  const realHome = await realpath(home)
  const prepare = async (value: string, executable = false): Promise<string> => {
    const equal = value.startsWith('--') ? value.indexOf('=') : -1
    const path = value.slice(equal + 1)
    const parts = path.split('/')
    const lastParent = parts.lastIndexOf('..')
    if (!posix.isAbsolute(path)) {
      return value
    }
    const direct = [home, realHome].some((source) => within(normalizePosixDots(path), source))
    if (lastParent === -1 && direct) {
      return value
    }
    // An alias outside the home can break on rename. Resolve its directory
    // while the old topology exists, without following the executable itself.
    let physical: string
    try {
      physical = await resolveToolDirectory(path, parts, lastParent)
    } catch {
      // Unavailable external tools can stay unchanged. Avoid including saved
      // environment values in the error if the home itself may be involved.
      if (direct || [home, realHome].some((source) => within(posix.normalize(path), source))) {
        throw new Error('Repair the unresolved tool path through the bot home before moving.')
      }
      return value
    }
    // Directory options may name the alias itself. A trailing '/.' requires
    // a directory and avoids dereferencing a final file symlink.
    if (!executable && !within(physical, realHome)) {
      const directory = await realpath(`${path}/.`).catch(() => null)
      if (directory && within(directory, realHome)) {
        physical = directory
      }
    }
    if (
      !within(physical, realHome) &&
      (direct || physical === path || !(await traversesHome(path, realHome)))
    ) {
      return value
    }
    return value.slice(0, equal + 1) + physical
  }
  for (const server of json.servers) {
    const parsed = BotToolServerSchema.parse(server)
    if (!('command' in parsed)) {
      continue
    }
    server.command = await prepare(parsed.command, true)
    server.args = await Promise.all(parsed.args.map((arg) => prepare(arg)))
    for (const [key, value] of Object.entries(parsed.env ?? {})) {
      server.env[key] = await prepare(value)
    }
  }
  return `${JSON.stringify(json, null, 2)}\n`
}

/** Persist equivalent source paths while the old topology is still available. */
export async function prepareMovedBotToolCommands(home: string): Promise<void> {
  const text = await localToolsFile(home)
  if (text === null) {
    return
  }
  const updated = await canonicalToolPaths(home, text)
  if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(JSON.parse(updated))) {
    await stageCredentialFile(botToolsPath(home), updated, {
      durable: true,
      createDirectory: true,
      requirePrivateWindowsFile: true
    })
  }
}

export async function assertMovableToolsPath(home: string, destination?: string): Promise<void> {
  const text = await localToolsFile(home)
  if (text !== null) {
    rebasedTools(
      await canonicalToolPaths(home, text),
      await homePaths(home, home, destination ?? home, process.platform),
      process.platform
    )
  }
}

/** Only executable, argv and environment path values in Orca's saved stdio tools. */
export async function rebaseMovedBotTools(
  home: string,
  from: string,
  to: string,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  const text = await localToolsFile(home)
  if (text === null) {
    return
  }
  const updated = rebasedTools(text, await homePaths(home, from, to, platform), platform)
  if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(JSON.parse(updated))) {
    await stageCredentialFile(botToolsPath(home), updated, {
      durable: true,
      createDirectory: true,
      requirePrivateWindowsFile: true
    })
  }
}
