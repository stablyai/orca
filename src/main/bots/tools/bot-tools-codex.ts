// A Codex bot's own tools reach its threads as thread config, so they need no folder trust, and a
// thread started anywhere else never sees them.
import type { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import {
  BotFailureError,
  botFailure,
  botFailureEnglish
} from '../../../shared/bots/core/bot-failure-copy'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { BotToolProblem, BotToolServer } from '../../../shared/bot-tools'
import { readMcpServerTomlOwnership } from '../../codex/configuration/toml/config-toml-mcp-servers'
import type { CodexAppServerRpc } from '../../codex/app-server/codex-app-server-session'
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
  ownerStdioNames: ReadonlySet<string>,
  sessionId?: string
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
      // A bot's own servers learn the calling session; the host list's are shared across chats.
      const env =
        sessionId !== undefined && tools.botId !== null && !tools.hostNames.has(server.name)
          ? { ...server.env, [ORCA_AGENT_SESSION_ID_ENV]: sessionId }
          : server.env
      return env ? [...entries, [`${key}.env`, env]] : entries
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

async function readCodexOwnerServers(
  codexHome: string
): Promise<ReturnType<typeof readMcpServerTomlOwnership>> {
  try {
    return readMcpServerTomlOwnership(await readFile(join(codexHome, 'config.toml'), 'utf8'))
  } catch {
    return readMcpServerTomlOwnership('')
  }
}

/** Every server name in config.toml from the line scanner (fallback if strict TOML parsing fails). */
export async function readCodexOwnedToolNames(codexHome: string): Promise<ReadonlySet<string>> {
  return (await readCodexOwnerServers(codexHome)).names
}

/** The owner's stdio servers in config.toml, which a bot's url server of the same name breaks. */
export async function readCodexStdioToolNames(codexHome: string): Promise<ReadonlySet<string>> {
  return (await readCodexOwnerServers(codexHome)).commandNames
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
