// Reads other Perplexity sessions through `perplexity computer session`; ACP reports only the chat's own.

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { NativeChatSubagentState } from '#shared/native-chat/native-chat-types'
import type { AcpChildSessionObserverLaunch } from '../acp/launch/acp-launch-observers'
import { runPerplexityCommand } from './perplexity-command'

const READ_TIMEOUT_MS = 20_000
const MAX_STATUS_BYTES = 64 * 1024
const MAX_EXPORT_BYTES = 32 * 1024 * 1024
const TASK_URL = /\/computer\/tasks\/([0-9a-f-]{36})$/u

const detailSchema = lazyZodSchema(() =>
  z.looseObject({ kind: z.string(), text: z.string().catch('') })
)
const itemSchema = lazyZodSchema(() =>
  z.looseObject({
    type: z.literal('item'),
    id: z.string(),
    kind: z.string(),
    title: z.string().nullish().catch(undefined),
    tool_name: z.string().nullish().catch(undefined),
    status: z.string().nullish().catch(undefined),
    text: z.string().nullish().catch(undefined),
    markdown: z.string().nullish().catch(undefined),
    url: z.string().nullish().catch(undefined),
    detail: z.array(detailSchema).nullish().catch(undefined)
  })
)
const timeSchema = lazyZodSchema(() =>
  z.looseObject({
    type: z.enum(['task', 'turn']),
    at: z.string().nullish().catch(undefined),
    updated_at: z.string().nullish().catch(undefined)
  })
)
const statusSchema = lazyZodSchema(() => z.looseObject({ status: z.string() }))

export type PerplexitySessionItem = z.infer<typeof itemSchema>
export type PerplexitySessionExport = {
  items: PerplexitySessionItem[]
  /** When its first turn began and when it last changed, in epoch milliseconds. */
  startedAt?: number
  updatedAt?: number
}
export type PerplexitySessionReader = {
  /** Undefined when the status is one Orca doesn't know. */
  state(id: string): Promise<NativeChatSubagentState | undefined>
  read(id: string): Promise<PerplexitySessionExport>
}

// Map lookups avoid treating __proto__ as a recognized status.
const STATES: ReadonlyMap<string, NativeChatSubagentState> = new Map([
  ['pending', 'working'],
  ['running', 'working'],
  ['completed', 'completed'],
  ['failed', 'failed'],
  ['timed_out', 'failed'],
  ['cancelled', 'stopped']
] satisfies [string, NativeChatSubagentState][])

/** The session a subagent item or link points to. */
export function perplexityTaskId(url: string | null | undefined): string | undefined {
  return url ? TASK_URL.exec(url)?.[1] : undefined
}

function epochMs(value: string | null | undefined): number | undefined {
  const ms = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(ms) ? ms : undefined
}

export function parsePerplexitySessionExport(stdout: string): PerplexitySessionExport {
  const session: PerplexitySessionExport = { items: [] }
  for (const line of stdout.split('\n')) {
    if (!line.trim()) {
      continue
    }
    let row: unknown
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    const item = itemSchema.safeParse(row)
    if (item.success) {
      session.items.push(item.data)
      continue
    }
    const time = timeSchema.safeParse(row).data
    if (time?.type === 'turn') {
      session.startedAt ??= epochMs(time.at)
    } else if (time) {
      session.updatedAt = epochMs(time.updated_at)
    }
  }
  return session
}

export function createPerplexitySessionReader(
  launch: AcpChildSessionObserverLaunch,
  signal: AbortSignal
): PerplexitySessionReader {
  const { env, command, prefixArgs, configuredProgram } = launch
  // A chat on the stock CLI may have kept running without a resolved program, so that one is looked up.
  const configured =
    configuredProgram && command ? { command, prefixArgs: prefixArgs ?? [] } : undefined
  const read = async (args: readonly string[], maxOutputBytes: number): Promise<string> => {
    const result = await runPerplexityCommand({
      args: ['computer', 'session', ...args],
      ...(configured ? { configured } : {}),
      env,
      signal,
      timeoutMs: READ_TIMEOUT_MS,
      maxOutputBytes
    })
    if (!result || result.timedOut || result.stdoutTruncated || result.code !== 0) {
      throw new Error('The Perplexity CLI could not read the session')
    }
    return result.stdout
  }
  return {
    state: async (id) =>
      STATES.get(
        statusSchema.parse(JSON.parse(await read(['show', id, '--json'], MAX_STATUS_BYTES))).status
      ),
    read: async (id) =>
      parsePerplexitySessionExport(
        await read(['export', id, '--format', 'jsonl'], MAX_EXPORT_BYTES)
      )
  }
}
