// A Pi bot's own tools reach its session through an extension Orca loads with it, which registers
// them for that session only (Pi 0.99+); nothing is written to the owner's mcp.json or the folder's.
// Their config holds the bot's relay key, so it reaches Pi in a handoff file the extension reads once
// and removes: the environment Pi starts with, which its commands can read, holds only the path.
import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { BotToolServer } from '../../shared/bot-tools'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { headersBesideRelayKey } from './tool-relay/bot-tool-relay-grants'

export const PI_BOT_TOOLS_FILE_ENV = 'ORCA_PI_BOT_TOOLS_FILE'
export const PI_BOT_TOOLS_EXTENSION_FILE = 'orca-bot-tools.ts'
const HANDOFF_FOLDER = 'pi-bot-tools'

/**
 * An extension that registers the servers `envName` holds (Pi's `mcp.json` entries, by name). The
 * variable is dropped once read so the commands Pi runs don't inherit it, and kept for the process
 * so a reload, which reruns this in a fresh runtime, registers them again; a server Pi refuses is
 * skipped, since an extension that throws stops Pi.
 */
export function piMcpServersExtensionSource(envName: string): string {
  return [
    `const KEPT = Symbol.for('orca.${envName}')`,
    'export default function (pi) {',
    `  globalThis[KEPT] ??= process.env.${envName}`,
    `  delete process.env.${envName}`,
    '  const raw = globalThis[KEPT]',
    "  if (!raw || typeof pi.registerMcpServer !== 'function') return",
    '  for (const [name, config] of Object.entries(JSON.parse(raw))) {',
    '    try {',
    '      pi.registerMcpServer(name, config)',
    '    } catch (error) {',
    '      console.error(`Orca could not add the tool ${name}:`, error)',
    '    }',
    '  }',
    '}',
    ''
  ].join('\n')
}

/** `piMcpServersExtensionSource`, reading the servers from the handoff file `PI_BOT_TOOLS_FILE_ENV` names. */
export const PI_BOT_TOOLS_EXTENSION_SOURCE = [
  "import { readFileSync, rmSync } from 'node:fs'",
  `const KEPT = Symbol.for('orca.${PI_BOT_TOOLS_FILE_ENV}')`,
  'export default function (pi) {',
  `  const file = process.env.${PI_BOT_TOOLS_FILE_ENV}`,
  `  delete process.env.${PI_BOT_TOOLS_FILE_ENV}`,
  '  if (file && globalThis[KEPT] === undefined) {',
  "    try { globalThis[KEPT] = readFileSync(file, 'utf8') } catch {}",
  '    try { rmSync(file, { force: true }) } catch {}',
  '  }',
  '  const raw = globalThis[KEPT]',
  "  if (!raw || typeof pi.registerMcpServer !== 'function') return",
  '  for (const [name, config] of Object.entries(JSON.parse(raw))) {',
  '    try {',
  '      pi.registerMcpServer(name, config)',
  '    } catch (error) {',
  '      console.error(`Orca could not add the tool ${name}:`, error)',
  '    }',
  '  }',
  '}',
  ''
].join('\n')

/** The servers as Pi's `mcp.json` entries, by name. */
export function piMcpServersConfig(servers: readonly BotToolServer[]): string {
  return JSON.stringify(
    Object.fromEntries(
      servers.map((server) => [
        server.name,
        'url' in server
          ? { url: server.url, ...(server.headers ? { headers: server.headers } : {}) }
          : {
              command: server.command,
              args: server.args,
              ...(server.env ? { env: server.env } : {})
            }
      ])
    )
  )
}

/** The servers as Pi's `mcp.json` entries, by name; null when there are none. */
export function piBotToolsConfig(tools: SessionMcpTools): string | null {
  return tools.servers.length === 0 ? null : piMcpServersConfig(tools.servers)
}

/** The servers as `piBotToolsConfig` gives them, without the relay key, to tell launches apart. */
export function piBotToolsKey(tools: SessionMcpTools): string {
  return piMcpServersConfig(
    tools.servers.map((server) =>
      'url' in server
        ? { ...server, headers: headersBesideRelayKey(server.url, server.headers) }
        : server
    )
  )
}

/** Each live handoff's bot, by path, so a deleted bot's go at once. */
const liveHandoffs = new Map<string, string>()

/** The handoff folder, made or kept owner-only; refused unless it is a real folder of this user's. */
const HANDOFF_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/

/** `folder` when it is this user's own real folder, made owner-only; it throws otherwise. */
async function ownHandoffFolder(folder: string): Promise<string> {
  // Windows has no POSIX modes; the folder lives in the user's own app data (see the PR's limits).
  if (process.platform === 'win32') {
    return folder
  }
  const info = await lstat(folder)
  if (!info.isDirectory() || info.uid !== process.getuid?.()) {
    throw new Error("Orca won't hand a bot's tools to Pi through a folder that isn't its own.")
  }
  if ((info.mode & 0o077) !== 0) {
    await chmod(folder, 0o700)
  }
  return folder
}

/** Where a launch's handoff will be; nothing is there until its start writes it. */
export function piBotToolsHandoffPath(dataDirectory: string): string {
  return join(dataDirectory, HANDOFF_FOLDER, `${randomUUID()}.json`)
}

/** Writes `config` to the new handoff file at `path`, which only this user can read, for `owner`. */
export async function writePiBotToolsHandoff(
  path: string,
  config: string,
  owner: string
): Promise<void> {
  const folder = dirname(path)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  await ownHandoffFolder(folder)
  await writeFile(path, config, { mode: 0o600, flag: 'wx' })
  liveHandoffs.set(path, owner)
}

/** A start is over (opened, failed, withdrawn, or spawned no Pi): its handoff goes. */
export async function removePiBotToolsHandoff(path: string): Promise<void> {
  liveHandoffs.delete(path)
  await rm(path, { force: true })
}

/** The bot's grants ended: its handoffs go. */
export async function forgetPiBotToolsHandoffs(owner: string): Promise<void> {
  const paths = [...liveHandoffs].filter(([, of]) => of === owner).map(([path]) => path)
  await Promise.all(paths.map((path) => removePiBotToolsHandoff(path).catch(() => {})))
}

/** At app start: an earlier run's handoffs, which no Pi start still needs, go. */
export async function sweepPiBotToolsHandoffs(
  dataDirectory: string,
  before = Date.now()
): Promise<void> {
  // A missing, linked or foreign folder holds nothing of Orca's to sweep.
  const folder = await ownHandoffFolder(join(dataDirectory, HANDOFF_FOLDER)).catch(() => null)
  if (!folder) {
    return
  }
  const names = (await readdir(folder).catch(() => [])).filter((name) => HANDOFF_NAME.test(name))
  for (const name of names) {
    const path = join(folder, name)
    const written = await lstat(path).then(
      (info) => (info.isFile() ? info.mtimeMs : Infinity),
      () => Infinity
    )
    if (written <= before && !liveHandoffs.has(path)) {
      await rm(path, { force: true }).catch(() => {})
    }
  }
}
