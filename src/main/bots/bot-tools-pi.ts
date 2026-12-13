// A Pi bot's own tools reach its session through an extension Orca loads with it, which registers
// them for that session only (Pi 0.99+); nothing is written to the owner's mcp.json or the folder's.
// Their config holds the bot's relay key, so it reaches Pi in a handoff file the extension reads once
// and removes: the environment Pi starts with, which its commands can read, holds only the path.
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BotToolServer } from '../../shared/bot-tools'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { headersBesideRelayKey } from './tool-relay/bot-tool-relay-grants'

export const PI_BOT_TOOLS_FILE_ENV = 'ORCA_PI_BOT_TOOLS_FILE'
export const PI_BOT_TOOLS_EXTENSION_FILE = 'orca-bot-tools.ts'
const HANDOFF_FOLDER = 'pi-bot-tools'
/** A handoff no Pi took by then (it never started) goes at the next write. */
const HANDOFF_MAX_AGE_MS = 10 * 60 * 1000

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

/**
 * Writes `config` to a new handoff file only this user can read, in Orca's data folder, and
 * returns its path; handoffs older than any Pi start go first.
 */
export async function writePiBotToolsHandoff(
  dataDirectory: string,
  config: string
): Promise<string> {
  const folder = join(dataDirectory, HANDOFF_FOLDER)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const now = Date.now()
  for (const name of await readdir(folder).catch(() => [])) {
    const path = join(folder, name)
    const written = await stat(path).then(
      (info) => info.mtimeMs,
      () => now
    )
    if (now - written > HANDOFF_MAX_AGE_MS) {
      await rm(path, { force: true }).catch(() => {})
    }
  }
  const path = join(folder, `${randomUUID()}.json`)
  await writeFile(path, config, { mode: 0o600, flag: 'wx' })
  return path
}
