import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

/** The oldest item a read reached; the next read takes what came before it. */
export type AgentReadCursor = { epoch: string; sequence: number; itemId: string }

const CursorFields = lazyZodSchema(() =>
  z.tuple([z.string().min(1), z.number().int().positive(), z.string().min(1)])
)

export function encodeAgentReadCursor({ epoch, sequence, itemId }: AgentReadCursor): string {
  return Buffer.from(JSON.stringify([epoch, sequence, itemId])).toString('base64url')
}

export function decodeAgentReadCursor(encoded: string): AgentReadCursor | null {
  try {
    const [epoch, sequence, itemId] = CursorFields.parse(
      JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    )
    const cursor = { epoch, sequence, itemId }
    // Buffer skips characters outside base64url, so accept only the exact text we encode.
    return encodeAgentReadCursor(cursor) === encoded ? cursor : null
  } catch {
    return null
  }
}
