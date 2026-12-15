// A Codex bot's own tools reach its threads as thread config, so they need no folder trust, and a
// thread started anywhere else never sees them.
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { BotFailureError, botFailure, botFailureEnglish } from '../../shared/bots/bot-failure-copy'
import type { BotToolProblem, BotToolServer } from '../../shared/bot-tools'
import { readMcpServerTomlOwnership } from '../codex/configuration/toml/config-toml-mcp-servers'
import { agentMcpConfigEntryDisabled } from '../../shared/mcp/agent-mcp-config-entry'
import { parseAgentMcpConfigText } from '../mcp-servers/agent-configs/agent-mcp-config-read'
import type { CodexAppServerRpc } from '../codex/app-server/codex-app-server-session'
import { openWithoutRefusedCodexServers } from './bot-tools-codex-conflicts'

/** A bot url server that Codex would merge into the owner's stdio server of the same name. */
export function isTakenByCodexStdio(
  server: BotToolServer,
  ownerStdioNames: ReadonlySet<string>
): boolean {
  return 'url' in server && ownerStdioNames.has(server.name)
}

/**
 * The servers as a thread's config: dotted keys add to the owner's servers instead of replacing them.
 * Codex merges a server into the owner's of the same name, and a url merged into the owner's stdio
 * server stops every thread from starting, so such a server is left out and theirs runs instead.
 */
export function codexBotToolsThreadConfig(
  tools: SessionMcpTools,
  ownerStdioNames: ReadonlySet<string>
): Record<string, unknown> {
  return Object.fromEntries(
    tools.servers.flatMap((server): [string, unknown][] => {
      if (isTakenByCodexStdio(server, ownerStdioNames)) {
        return []
      }
      const key = `mcp_servers.${server.name}`
      if ('url' in server) {
        const entries: [string, unknown][] = [[`${key}.url`, server.url]]
        if (server.headers) {
          entries.push([`${key}.http_headers`, server.headers])
        }
        return entries
      }
      const entries: [string, unknown][] = [
        [`${key}.command`, server.command],
        [`${key}.args`, server.args]
      ]
      return server.env ? [...entries, [`${key}.env`, server.env]] : entries
    })
  )
}

const StartedThread = lazyZodSchema(() => z.object({ thread: z.object({ id: z.string() }) }))

/**
 * A thread in the bot folder with the bot's own servers, as its turns start one. A server Codex
 * refuses to merge into its own of that name is left out, `onRefused` hears it, and the open retries.
 */
export async function codexThread(
  rpc: Pick<CodexAppServerRpc, 'request'>,
  cli: { folder: string },
  tools: SessionMcpTools,
  ownerStdioNames: ReadonlySet<string>,
  onRefused?: (name: string) => void
): Promise<{ threadId: string; leftOut: string[] }> {
  const { opened, leftOut } = await openWithoutRefusedCodexServers(
    codexBotToolsThreadConfig(tools, ownerStdioNames),
    (config) => rpc.request('thread/start', { cwd: cli.folder, ephemeral: true, config }),
    { onRefused }
  )
  const id = StartedThread.safeParse(opened).data?.thread.id
  if (!id) {
    throw new BotFailureError('toolCodexNoThread')
  }
  return { threadId: id, leftOut }
}

type CodexOwnerServers = ReturnType<typeof readMcpServerTomlOwnership> & {
  disabledNames: ReadonlySet<string>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

async function readCodexOwnerServers(codexHome: string): Promise<CodexOwnerServers> {
  let config = ''
  try {
    config = await readFile(join(codexHome, 'config.toml'), 'utf8')
  } catch {
    // An absent or unreadable file has no inherited servers.
  }
  const ownership = readMcpServerTomlOwnership(config)
  const disabledNames = new Set<string>()
  const servers = parseAgentMcpConfigText(config, 'toml')?.mcp_servers
  if (isRecord(servers)) {
    for (const [name, raw] of Object.entries(servers)) {
      if (isRecord(raw) && agentMcpConfigEntryDisabled(raw, 'codex-toml')) {
        disabledNames.add(name)
      }
    }
  }
  return { ...ownership, disabledNames }
}

/** The owner's enabled servers in their account's config.toml, which every Codex thread loads. */
export async function readCodexInheritedToolNames(codexHome: string): Promise<string[]> {
  const servers = await readCodexOwnerServers(codexHome)
  return [...servers.names].filter((name) => !servers.disabledNames.has(name))
}

/** The owner's enabled stdio servers in that config.toml, which a bot's url server of the same name breaks. */
export async function readCodexStdioToolNames(codexHome: string): Promise<ReadonlySet<string>> {
  const servers = await readCodexOwnerServers(codexHome)
  return new Set([...servers.commandNames].filter((name) => !servers.disabledNames.has(name)))
}

/** Each bot url server named like an owner's stdio server: its threads run the owner's server instead. */
export function codexTakenToolProblems(
  servers: readonly BotToolServer[],
  ownerStdioNames: ReadonlySet<string>
): Record<string, BotToolProblem> {
  return Object.fromEntries(
    servers
      .filter((server) => isTakenByCodexStdio(server, ownerStdioNames))
      .map(({ name }): [string, BotToolProblem] => [name, codexTakenToolProblem(name)])
  )
}

export const codexTakenToolProblem = (name: string): BotToolProblem => ({
  kind: 'failed',
  detail: botFailureEnglish(botFailure('toolNameTakenByCodexStdio', { name }))
})

const StatusList = lazyZodSchema(() =>
  z.object({
    data: z.array(
      z.looseObject({
        name: z.string(),
        runtimeStatus: z.string().optional(),
        toolsError: z.string().nullish()
      })
    )
  })
)

/** What app-server's `mcpServerStatus/list` says is wrong with each of `names`. */
export function codexToolProblems(
  answer: unknown,
  names: readonly string[]
): Map<string, BotToolProblem> {
  const problems = new Map<string, BotToolProblem>(
    names.map((name) => [name, { kind: 'unconfirmed' }])
  )
  const wanted = new Set(names)
  for (const server of StatusList.safeParse(answer).data?.data ?? []) {
    if (!wanted.has(server.name)) {
      continue
    }
    if (server.runtimeStatus === 'connected') {
      problems.delete(server.name)
    } else if (server.runtimeStatus === 'authenticationRequired') {
      problems.set(server.name, { kind: 'sign-in' })
    } else if (
      server.runtimeStatus === 'failed' ||
      (server.toolsError && server.runtimeStatus !== 'connected')
    ) {
      problems.set(server.name, {
        kind: 'failed',
        ...(server.toolsError ? { detail: sliceAtCodeUnitLimit(server.toolsError, 400) } : {})
      })
    }
  }
  return problems
}
