// Path builders and the route shape for cloud-bots-routes.ts: every id is checked against the
// wire before it becomes part of a URL.
import { z } from 'zod'
import { BotId, GitSha, RunId, TaskKey } from '../../shared/cloud-bots/cloud-bots-wire-primitives'
import type {
  CloudBotsOp,
  CloudBotsParams,
  CloudBotsValue
} from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'

export const DEFAULT_TIMEOUT_MS = 15_000
/** Beyond the server's long-poll wait, so the poll ends on the server's answer, not ours. */
export const LONG_POLL_SLACK_MS = 5_000

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export type Route<K extends CloudBotsOp> = {
  method: Method
  /** Throws InvalidParams for an id the wire would refuse, before any request. */
  path: (params: CloudBotsParams<K>) => string
  /** The strict wire request the body must satisfy. */
  body?: z.ZodType
  response: z.ZodType<CloudBotsValue<K>>
  timeoutMs?: (params: CloudBotsParams<K>) => number
}

export class InvalidParams extends Error {}

export function seg(schema: z.ZodType<string>, value: unknown): string {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new InvalidParams()
  }
  return encodeURIComponent(parsed.data)
}

export const CheckId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const InspectPath = z.string().max(4_096)

export function query(entries: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) {
      search.set(key, String(value))
    }
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

export const BASE = '/v1/cloud-bots'
export const bot = (p: { botId: string }): string => `${BASE}/${seg(BotId, p.botId)}`
export const run = (p: { runId: string }): string => `${BASE}/runs/${seg(RunId, p.runId)}`
export const task = (p: { runId: string; taskKey: string }): string =>
  `${run(p)}/tasks/${seg(TaskKey, p.taskKey)}`
export const inspect = (p: { sha: string; path?: string }): string => {
  if (!GitSha.safeParse(p.sha).success || !InspectPath.safeParse(p.path ?? '').success) {
    throw new InvalidParams()
  }
  return query({ sha: p.sha, path: p.path })
}
