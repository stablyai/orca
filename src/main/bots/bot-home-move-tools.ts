import { readFile, realpath, lstat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { BotToolServerSchema } from '../../shared/bot-tools'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { stageCredentialFile } from '../credentials/credential-file-io'
import { botToolsPath } from './bot-tools-path'

function movedPath(value: string, from: string, to: string, platform: NodeJS.Platform): string {
  const paths = platform === 'win32' ? win32 : posix
  // Dot segments do not traverse links. Keep parent segments so a symlink/.. retains its meaning.
  const normalize = (path: string) =>
    platform === 'win32'
      ? paths.normalize(path)
      : path
          .replace(/\/+/g, '/')
          .replace(/\/(?:\.\/)+/g, '/')
          .replace(/\/\.$/, '')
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

function rebasedTools(text: string, from: string, to: string, platform: NodeJS.Platform): string {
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
      server.command = movedPath(server.command, from, to, platform)
      server.args = server.args.map((arg: string) => movedPath(arg, from, to, platform))
      for (const [key, value] of Object.entries(server.env ?? {})) {
        if (typeof value === 'string') {
          server.env[key] = movedPath(value, from, to, platform)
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

export async function assertMovableToolsPath(home: string, destination?: string): Promise<void> {
  const text = await localToolsFile(home)
  if (text !== null) {
    rebasedTools(text, home, destination ?? home, process.platform)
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
  const updated = rebasedTools(text, from, to, platform)
  if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(JSON.parse(updated))) {
    await stageCredentialFile(botToolsPath(home), updated, {
      durable: true,
      createDirectory: true,
      requirePrivateWindowsFile: true
    })
  }
}
