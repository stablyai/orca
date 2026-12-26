import { open } from 'node:fs/promises'
import { z } from 'zod'
import type { AgentSessionCost } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { PiRpcSession } from './rpc-session'

const statsCostSchema = z.object({
  cost: z.number().finite().nonnegative().optional()
})

const headerTimestampSchema = z.object({
  timestamp: z.string().min(1)
})

export function extractPiStatsCost(value: unknown, at: number): AgentSessionCost | undefined {
  const parsed = statsCostSchema.safeParse(value)
  if (!parsed.success || parsed.data.cost === undefined) {
    return undefined
  }
  return { totalUsd: parsed.data.cost, capturedAt: at }
}

export async function readPiSessionStartedAt(sessionFile: string): Promise<number | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(sessionFile, 'r')
    const buffer = Buffer.alloc(4096)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead <= 0) {
      return undefined
    }
    const text = buffer.toString('utf8', 0, bytesRead)
    const newline = text.indexOf('\n')
    const firstLine = (newline === -1 ? text : text.slice(0, newline)).trim()
    if (!firstLine) {
      return undefined
    }
    const parsed = headerTimestampSchema.safeParse(JSON.parse(firstLine))
    if (!parsed.success) {
      return undefined
    }
    const ms = Date.parse(parsed.data.timestamp)
    return Number.isFinite(ms) ? ms : undefined
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => {})
  }
}

export function seedPiSessionMetrics(
  session: PiRpcSession,
  sessionFile: string,
  retriesRemaining = 5
): void {
  void readPiSessionStartedAt(sessionFile)
    .then((startedAt) => {
      if (startedAt !== undefined) {
        session.turns.context.setSessionStartedAt(startedAt)
      } else if (retriesRemaining > 0 && !session.connection.closed) {
        setTimeout(() => {
          if (!session.connection.closed && !session.turns.context.hasSessionStartedAt()) {
            seedPiSessionMetrics(session, sessionFile, retriesRemaining - 1)
          }
        }, 1_000).unref?.()
      }
      return session.connection.request('get_session_stats')
    })
    .then((stats) => {
      if (!session.connection.closed) {
        session.lane.apply(session.turns.context.stats(stats, Date.now()))
      }
    })
    .catch(() => {})
}
